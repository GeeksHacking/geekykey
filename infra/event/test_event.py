import asyncio
import json
import runpy
import unittest
from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import pulumi
from pulumi.runtime import Mocks, set_mocks
from pulumi.runtime import test as pulumi_test
from pulumi.runtime.mocks import MockMonitor

from catalog import Catalog, Retirement


class GoogleMocks(Mocks):
    def call(self, args):
        raise AssertionError(f"Unexpected provider lookup {args.token}")

    def new_resource(self, args):
        assert not args.resource_id
        assert args.typ in {
            "gcp:serviceaccount/account:Account",
            "gcp:serviceaccount/iAMMember:IAMMember",
            "gcp:artifactregistry/repository:Repository",
            "gcp:artifactregistry/repositoryIamMember:RepositoryIamMember",
            "gcp:secretmanager/secret:Secret",
            "gcp:secretmanager/secretIamMember:SecretIamMember",
            "gcp:cloudrun/service:Service",
            "gcp:cloudrun/iamMember:IamMember",
        }, args.typ
        state = dict(args.inputs)
        if args.typ == "gcp:serviceaccount/account:Account":
            email = f"{state['accountId']}@{state['project']}.iam.gserviceaccount.com"
            state.update(
                email=email,
                member=f"serviceAccount:{email}",
                name=f"projects/{state['project']}/serviceAccounts/{email}",
            )
        return args.name, state


class Monitor(MockMonitor):
    def __init__(self):
        super().__init__(GoogleMocks())
        self.protection = {}

    def RegisterResource(self, request):
        if request.custom:
            self.protection[request.name] = request.protect
        return super().RegisterResource(request)


def plan(data, stack, retirement=None, evidence=None):
    mock_gate = evidence is None
    if mock_gate:
        evidence = {"migrationTrust": {"repository": "example/alpha"}}
    monitor = Monitor()
    set_mocks(
        monitor.mocks,
        project="geekykey-event",
        stack=stack,
        preview=True,
        monitor=monitor,
    )
    if retirement is not None:
        evidence = {**evidence, "retirement": retirement}
    pulumi.runtime.set_all_config(
        {
            "geekykey-event:" + key: value
            if isinstance(value, str)
            else json.dumps(value)
            for key, value in evidence.items()
        }
    )
    outputs = {}

    @pulumi_test
    def run():
        with (
            patch("event.verify") if mock_gate else nullcontext(),
            patch("catalog.read_catalog", return_value=json.dumps(data)),
            patch.object(pulumi, "export") as export,
        ):
            runpy.run_path("__main__.py")
        key, handoff = export.call_args.args
        assert key == "handoff"
        return pulumi.Output.from_input(handoff).apply(outputs.update)

    run()
    resources = {
        r.id: (r.urn.split("::")[-2].split("$")[-1], r.state)
        for r in monitor.resources.values()
    }
    return resources, outputs, monitor.protection


class EventTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.enterClassContext(asyncio.Runner())

    def setUp(self):
        self.data = json.loads(Path("catalog.example.json").read_text())
        self.alpha, self.beta = self.data["events"]

    def test_grants_and_release(self):
        resources, outputs, protection = plan(self.data, "ev-alpha-prod")
        name = "ev-alpha-prod"
        runtime = f"serviceAccount:{name}@example-events.iam.gserviceaccount.com"
        deployer = runtime.replace(name, name + "-deployer")
        trust = (
            "principalSet://iam.googleapis.com/projects/123456789/locations/global/"
            "workloadIdentityPools/event-releases/attribute.release/100_101_production_main"
        )
        grants = {
            "push": ("repository", name, "roles/artifactregistry.writer", deployer),
            "deploy": ("service", name, "roles/run.viewer", deployer),
            "invoke": ("service", name, "roles/run.invoker", "allUsers"),
            "read-app-secrets": (
                "secretId",
                name + "-app-secrets",
                "roles/secretmanager.secretAccessor",
                runtime,
            ),
            "read-migration-database-url": (
                "secretId",
                name + "-migration-database-url",
                "roles/secretmanager.secretAccessor",
                deployer,
            ),
            "act-as": (
                "serviceAccountId",
                resources["runtime"][1]["name"],
                "roles/iam.serviceAccountUser",
                deployer,
            ),
            "release": (
                "serviceAccountId",
                resources["deployer"][1]["name"],
                "roles/iam.workloadIdentityUser",
                trust,
            ),
        }
        self.assertEqual(
            resources.keys(),
            grants.keys()
            | {
                "api",
                "images",
                "runtime",
                "deployer",
                "app-secrets",
                "migration-database-url",
            },
        )
        for label, (field, target, role, member) in grants.items():
            kind, props = resources[label]
            self.assertTrue(kind.lower().endswith("iammember"), kind)
            self.assertEqual(
                (props[field], props["role"], props["member"]), (target, role, member)
            )
        self.assertEqual(
            {k for k, v in protection.items() if v}, resources.keys() - {"release"}
        )
        spec = resources["api"][1]["template"]["spec"]
        self.assertEqual(spec["serviceAccountName"], runtime.split(":")[1])
        (container,) = spec["containers"]
        self.assertEqual(
            container["image"], outputs["IMAGE"] + "@" + self.alpha["release"]["digest"]
        )
        self.assertEqual(outputs["IMAGE_DIGEST"], self.alpha["release"]["digest"])
        self.assertEqual(outputs["RELEASE_COMMIT"], self.alpha["release"]["commit"])
        self.assertNotIn("signature", str(outputs))
        env = {v["name"]: v for v in container["envs"]}
        self.assertEqual(
            env["APP_SECRETS"]["valueFrom"]["secretKeyRef"],
            {"name": name + "-app-secrets", "key": "2"},
        )
        self.assertEqual(env["DEV_AUTH_ENABLED"]["value"], "false")
        self.assertNotIn("EVENT_ID", env)
        self.assertNotIn("GEEKYKEY_PUBLIC_URL", env)
        self.assertNotIn("CLAIMS", str((resources, outputs)))
        self.assertEqual(
            outputs["MIGRATION_SECRET"], name + "-migration-database-url:3"
        )
        self.assertEqual(outputs["proposed_registration"]["token_kinds"], "off")

    def test_optional_login_and_warm_instance(self):
        self.alpha.update(portal_sign_in=True, token_kinds="event")
        self.alpha["release"]["warm"] = True
        resources, outputs, _ = plan(self.data, "ev-alpha-prod")
        template = resources["api"][1]["template"]
        self.assertEqual(
            template["metadata"]["annotations"]["autoscaling.knative.dev/minScale"], "1"
        )
        env = {
            v["name"]: v.get("value") for v in template["spec"]["containers"][0]["envs"]
        }
        self.assertEqual(env["EVENT_ID"], "alpha")
        self.assertEqual(env["GEEKYKEY_PUBLIC_URL"], self.alpha["geekykey_public"])
        self.assertEqual(outputs["proposed_registration"]["token_kinds"], "event")

    def test_missing_or_wrong_evidence_prevents_registration(self):
        for config in [
            {},
            {"migrationTrust": {"repository": "GeeksHacking/event-template"}},
        ]:
            with (
                patch.object(Monitor, "RegisterResource") as register,
                self.assertRaises((ValueError, pulumi.ConfigMissingError)),
            ):
                plan(self.data, "ev-alpha-prod", evidence=config)
            register.assert_not_called()

    def test_github_rejection_prevents_registration(self):
        directory = Path(self.enterContext(TemporaryDirectory()))
        (directory / "migration-receipt.json").write_bytes(
            Path("fixtures/migration-v1.json").read_bytes()
        )
        (directory / "approval.json").write_text(
            json.dumps(
                {
                    "nonce": "a" * 64,
                    "run_id": 123,
                    "run_attempt": 1,
                    "purpose": "release",
                }
            )
        )
        with (
            patch("evidence.operator_directory", return_value=directory),
            patch("evidence.github", return_value=[]) as github,
            patch.object(Monitor, "RegisterResource") as register,
            self.assertRaises(ValueError),
        ):
            plan(
                self.data,
                "ev-alpha-prod",
                evidence={"migrationTrust": {"repository": "external/alpha"}},
            )
        github.assert_called_once()
        register.assert_not_called()

    def test_legacy_pins_do_not_block_another_stack(self):
        del self.alpha["release"]["commit"]
        plan(self.data, "ev-beta-prod")
        with self.assertRaisesRegex(ValueError, "reviewed commit"):
            plan(
                self.data,
                "ev-alpha-prod",
                evidence={"migrationTrust": {"repository": "example/alpha"}},
            )

    def test_bootstrap(self):
        resources, outputs, _ = plan(self.data, "ev-beta-prod", evidence={})
        self.assertFalse({"api", "invoke", "deploy"} & resources.keys())
        self.assertNotIn("proposed_registration", outputs)
        self.assertNotIn("IMAGE_DIGEST", outputs)
        self.assertEqual(outputs["APP_SECRET_ID"], "ev-beta-prod-app-secrets")

    def test_add_and_retire(self):
        self.beta["release"] = self.alpha["release"]
        staging = dict(
            self.alpha,
            environment="staging",
            api="https://api.stg.invalid",
            web="https://stg.invalid",
        )
        self.data["events"].append(staging)

        def plans(events):
            data = dict(self.data, events=events)
            return {
                e.stack: plan(data, e.stack)
                for e in Catalog.model_validate(data).events
            }

        first = plans([self.alpha, staging])
        both = plans(self.data["events"])
        remaining = plans([self.beta, staging])
        self.assertEqual(first, {k: v for k, v in both.items() if k != "ev-beta-prod"})
        self.assertEqual(
            remaining, {k: v for k, v in both.items() if k != "ev-alpha-prod"}
        )
        identities = set()
        for stack, (resources, outputs, _) in both.items():
            for label, field in [
                ("api", "name"),
                ("images", "repositoryId"),
                ("runtime", "accountId"),
                ("deployer", "accountId"),
                ("app-secrets", "secretId"),
                ("migration-database-url", "secretId"),
                ("release", "member"),
            ]:
                kind, props = resources[label]
                address = kind, props[field]
                self.assertNotIn(address, identities)
                identities.add(address)
            self.assertEqual(outputs["database"], stack.replace("-", "_"))
        review = {
            "stack": "ev-alpha-prod",
            "traffic_drained": True,
            "backup_retained": True,
            "registration_removed": True,
            "worker_key_revoked": True,
            "claims_detached": True,
            "kinds_detached": True,
            "survivors_verified": True,
        }
        with self.assertRaisesRegex(ValueError, "cannot authorize retirement"):
            plan(self.data, review["stack"], review, evidence={})
        bootstrap = dict(self.data, events=[dict(self.alpha, release=None)])
        original, _, _ = plan(bootstrap, review["stack"])
        retired, _, protected = plan(bootstrap, review["stack"], review)
        self.assertFalse(any(protected.values()))
        self.assertEqual(
            retired,
            {k: v for k, v in original.items() if k != "release"},
        )
        for key in review.keys() - {"stack"}:
            with self.assertRaises(ValueError):
                Retirement(**{**review, key: False})
            with self.assertRaises(ValueError):
                Retirement(**{k: v for k, v in review.items() if k != key})
        with self.assertRaises(ValueError):
            plan(self.data, "ev-beta-prod", review)

    def test_reject_unsafe_input(self):
        for change in [
            {"id": "showcase"},
            {"id": "alpha"},
            {"id": "Alpha"},
            {"id": "alpha-prod"},
            {"web": self.alpha["api"]},
            {"web": self.alpha["geekykey_public"]},
            {"api": "https://event-api.geekshacking.com"},
            {"web": "https://portal.geekshacking.com"},
            {"api": "http://unsafe.invalid"},
            {"repository_id": 101},
            {"ref": "refs/heads/other"},
            {"token_kinds": "shared"},
            {"release": dict(self.alpha["release"], app_version="latest")},
            {"release": dict(self.alpha["release"], digest="other/image:latest")},
            {"CLAIMS_STAND_IN_KEY": "forbidden"},
        ]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                Catalog.model_validate(
                    dict(self.data, events=[self.alpha, {**self.beta, **change}])
                )
        with self.assertRaises(ValueError):
            Catalog.model_validate(self.data).select("event-service")
