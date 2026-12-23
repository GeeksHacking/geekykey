"""Run the workflow's patch gate in a temporary Git repo. Requires PyYAML."""
from pathlib import Path
import subprocess as sp, tempfile, os, yaml

steps = yaml.safe_load(Path(__file__).with_name("backport-template.yml").read_text())["jobs"]["backport"]["steps"]
with tempfile.TemporaryDirectory() as directory:
    os.chdir(directory)
    def git(*args):
        return sp.check_output(["git", *args])
    git("init", "-q")
    source = Path("apps/event-service/src/fix.test.ts")
    source.parent.mkdir(parents=True)
    source.write_text("original\n")
    git("add", ".")
    git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "base")
    for case in ["clean", "mixed", "symlink", "conflict", "partial"]:
        git("reset", "--hard", "HEAD")
        source.write_text("fixed\n")
        if case == "mixed":
            Path("sponsor.png").write_text("event")
        if case == "symlink":
            source.unlink()
            source.symlink_to("other")
        git("add", str(source), *(["sponsor.png"] if case == "mixed" else []))
        patch = git("diff", "--cached")
        git("reset", "--hard", "HEAD")
        Path("change.diff").write_bytes(patch)
        if case == "conflict":
            source.write_text("diverged\n")
            git("add", str(source))
        result = sp.run(["bash", "-eo", "pipefail", "-c", steps[3]["run"]],
                        env=dict(os.environ, RUNNER_TEMP=directory, FILES="2" if case in ["mixed","partial"] else "1"))
        assert (result.returncode == 0) == (case == "clean"), case
        print(case, "passed")
