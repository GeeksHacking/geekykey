"""Only resources owned by one new event stack belong here."""

import pulumi
from pulumi_gcp import artifactregistry, cloudrun, secretmanager, serviceaccount

from catalog import Catalog, Event, Retirement
from evidence import Trust, verify


def provision(config: Catalog, event: Event, retirement: Retirement | None = None):
    name = event.stack
    if retirement and retirement.stack != name:
        raise ValueError("Retirement review belongs to another stack")
    if event.release is not None:
        if retirement is not None:
            raise ValueError("Release approval cannot authorize retirement")
        stack = pulumi.Config()
        verify(
            config,
            event,
            Trust.model_validate(stack.require_object("migrationTrust")),
            preview=pulumi.runtime.is_dry_run(),
        )
    project, region = config.project, config.region
    protected = retirement is None
    opts = pulumi.ResourceOptions(protect=protected)

    runtime = serviceaccount.Account(
        "runtime",
        project=project,
        account_id=name,
        opts=opts,
    )
    deployer = serviceaccount.Account(
        "deployer",
        project=project,
        account_id=f"{name}-deployer",
        opts=opts,
    )
    repo = artifactregistry.Repository(
        "images",
        project=project,
        location=region,
        repository_id=name,
        format="DOCKER",
        opts=opts,
    )
    image = f"{region}-docker.pkg.dev/{project}/{name}/event-service"

    def secret(suffix, reader):
        secret_id = f"{name}-{suffix}"
        bundle = secretmanager.Secret(
            suffix,
            project=project,
            secret_id=secret_id,
            replication={"auto": {}},
            opts=opts,
        )
        access = secretmanager.SecretIamMember(
            f"read-{suffix}",
            project=project,
            secret_id=bundle.secret_id,
            member=reader.member,
            role="roles/secretmanager.secretAccessor",
            opts=opts,
        )
        return secret_id, access

    app, app_access = secret("app-secrets", runtime)
    migration, _ = secret("migration-database-url", deployer)
    artifactregistry.RepositoryIamMember(
        "push",
        project=project,
        location=region,
        repository=repo.repository_id,
        member=deployer.member,
        role="roles/artifactregistry.writer",
        opts=opts,
    )
    serviceaccount.IAMMember(
        "act-as",
        service_account_id=runtime.name,
        member=deployer.member,
        role="roles/iam.serviceAccountUser",
        opts=opts,
    )
    if protected:
        pool = config.provider.split("/providers/")[0]
        scope = f"{event.owner_id}_{event.repository_id}_{event.environment}_main"
        # Trust is removed in the retirement update, before destroying the stack.
        serviceaccount.IAMMember(
            "release",
            service_account_id=deployer.name,
            member=f"principalSet://iam.googleapis.com/{pool}/attribute.release/{scope}",
            role="roles/iam.workloadIdentityUser",
        )

    handoff = {
        "PROJECT_ID": project,
        "REGION": region,
        "SERVICE": name,
        "DEPLOYER": deployer.email,
        "WORKLOAD_IDENTITY_PROVIDER": config.provider,
        "IMAGE": image,
        "APP_SECRET_ID": app,
        "MIGRATION_SECRET_ID": migration,
        "database": event.database,
        "app_login": f"{event.database}_app",
        "migration_login": f"{event.database}_mig",
    }
    release = event.release
    if release is None:
        return handoff

    settings = {
        "GEEKYKEY_SERVICE_URL": event.geekykey_service,
        "DEV_AUTH_ENABLED": "false",
        "TAP_COOLDOWN_SECONDS": "300",
        "ORGANIZERS": ",".join(event.organizers),
        "MAP_SCREENS": ",".join(event.map_screens),
    }
    if event.portal_sign_in:
        settings.update(EVENT_ID=event.id, GEEKYKEY_PUBLIC_URL=event.geekykey_public)
    envs = [{"name": key, "value": value} for key, value in settings.items()]
    envs.append(
        {
            "name": "APP_SECRETS",
            "value_from": {
                "secret_key_ref": {"name": app, "key": str(release.app_version)}
            },
        }
    )
    service = cloudrun.Service(
        "api",
        project=project,
        location=region,
        name=name,
        autogenerate_revision_name=True,
        template={
            "metadata": {
                "annotations": {
                    "autoscaling.knative.dev/minScale": "1" if release.warm else "0",
                    "autoscaling.knative.dev/maxScale": "2",
                    "run.googleapis.com/execution-environment": "gen1",
                    "run.googleapis.com/startup-cpu-boost": "true",
                }
            },
            "spec": {
                "service_account_name": runtime.email,
                "container_concurrency": 80,
                "containers": [
                    {
                        "image": f"{image}@{release.digest}",
                        "envs": envs,
                        "resources": {"limits": {"cpu": "1", "memory": "512Mi"}},
                    }
                ],
            },
        },
        traffics=[{"latest_revision": True, "percent": 100}],
        opts=pulumi.ResourceOptions(protect=protected, depends_on=[app_access, repo]),
    )
    for label, member, role in [
        ("invoke", "allUsers", "roles/run.invoker"),
        ("deploy", deployer.member, "roles/run.viewer"),
    ]:
        cloudrun.IamMember(
            label,
            project=project,
            location=region,
            service=service.name,
            member=member,
            role=role,
            opts=opts,
        )
    return {
        **handoff,
        "IMAGE_DIGEST": release.digest,
        "RELEASE_COMMIT": release.commit,
        "SECRETS": f"APP_SECRETS={app}:{release.app_version}",
        "MIGRATION_SECRET": f"{migration}:{release.migration_version}",
        "web": {
            "EVENT_API_URL": event.api,
            "VITE_LIVE_API": "1",
            "VITE_GEEKYKEY_PUBLIC_URL": event.geekykey_public,
        },
        "worker_key_name": f"EVENT_SERVICE_KEY_{event.id.upper()}",
        "proposed_registration": {
            "id": event.id,
            "name": event.name,
            "url": event.api,
            "public_url": event.web,
            "portal_sign_in": event.portal_sign_in,
            "token_kinds": event.token_kinds,
            "meetings": False,
        },
    }
