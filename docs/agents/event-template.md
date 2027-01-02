# Event template decisions

## Moving a fix from an event to the template (BAC-220)

Keep event branding, venue data, questions and sponsor assets in the event repository.
For a reusable fix, isolate the change and its regression test in one PR. If the event
needs an urgent fix, ship it there first. Otherwise start in the template.

Until automation is live, open a separate PR against GeeksHacking/event-template
for each reusable event fix. Link the original PR and Linear issue. Test the change
against a blank event. Check which existing events need their own PR since template
updates only reach new copies. Fix shared packages at their source and upgrade their
pinned versions separately.

### Backport automation is a prototype

The [workflow](../../.scratch/repo-split/backport-template.yml) lives outside
GitHub Actions. Run the [local patch tests](../../.scratch/repo-split/test-backport.py)
from the repo root with Python 3 and PyYAML.

```sh
python3 .scratch/repo-split/test-backport.py
actionlint .scratch/repo-split/backport-template.yml
```

Before activation, confirm publication rights (BAC-225) and adjust paths to the
extracted layout. Install a dedicated GitHub App on event-template with write access
to contents and pull requests. Protect the event repository's template-backport
environment with required reviewers and restrict deployments to main. Configure
BACKPORT_CLIENT_ID as a variable and BACKPORT_PRIVATE_KEY as an environment secret.
Trial the workflow in a disposable event repository under .github/workflows first.

Once enabled, apply the backport-template label before merging into main.
The prototype handles public GeeksHacking events and same-repository PRs only.
It proposes a draft template PR for clean patches under apps/event-web/src and
apps/event-service/src with ts, tsx or css extensions. Port conflicts, renames
and mixed changes manually. Review every draft for event-specific content even
when the paths pass. Run template CI and correct the PR title before merging.

## Sponsor rewards after the split (BAC-223 proposal)

Keep Passport usable without rewards. Consider separate optional modules for
collectibles, avatar customisation and a room. Developers select available modules.
Organisers configure enabled modules and assign rewards to booths.

A first trial could award a poster for the first qualifying Passport stamp at a
sponsor booth. Store the award once per event, participant and reward, including
when a station retries a tap. Let the participant place it in a fixed wall slot.
Keep the reusable inventory and display logic in the template. Keep each sponsor's
artwork, item catalogue, booth mappings and theme in the event repository.

Decide whether collections carry over between years before designing persistent
storage. Start with event-local inventory if the team agrees. Leave 3D objects
and free placement for later evaluation. These ideas do not block extraction.
