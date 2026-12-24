# BAC-224 inventory

## GitHub Actions in GeekyKey

Workflow | Job | Owner after extraction
--- | --- | ---
ci.yml | event-web | Event
ci.yml | geekykey-web | Shared GeekyKey
ci.yml | setup-page | Shared GeekyKey
ci.yml | geekykey-service | Shared GeekyKey
ci.yml | event-service | Event
ci.yml | smoke-test | Shared GeekyKey
ci.yml | split-integration | Shared GeekyKey and Event
ci.yml | updates | Shared GeekyKey
ci.yml | audit | Shared GeekyKey
deploy.yml | event-service | Event
deploy.yml | deploy | Event
event-service.yml | event-service | Event
release-package.yml | verify | Shared GeekyKey
release-package.yml | publish | Shared GeekyKey

## Drizzle history

The event deploy runs every file in journal order in its own database. The final column records which data each file touches. See the [plan](boundaries.md) before retiring any database.

Migration (.sql) | Data owner
--- | ---
0000_todays_tables | Event and shared claims
0001_tokens_without_a_foreign_key | Shared claims (remove link to event users)
0002_tokens_hold_current_owners | Shared claims
0003_taps_without_token_uids | Event
0004_stations_can_be_disabled | Event
0005_stations_hold_their_health | Event
0006_the_passport_reads_passport_stations | Event
0007_taps_are_never_unknown_token | Event
0008_the_old_columns_go | Event and shared claims
0009_users_can_set_their_names | Event
0010_the_used_login_links | Event
0011_the_passport_has_booths | Event
0012_each_station_runs_a_game | Event
0013_the_booth_is_on_the_station | Event
0014_the_passports_booth_goes | Event
0015_the_passport_has_links | Event
0016_tokens_have_kinds | Event user kinds and shared token kinds
0017_each_participant_answers_the_questions | Event
0018_two_guests_connect | Event
0019_organizers_split_participants_into_groups | Event
0020_connections_across_groups | Event
0021_connection_requests | Event
0022_participants_write_a_bio_and_a_contact_line | Event
0023_connections_keep_their_dice | Event
0024_connections_play_a_reaction_test | Event
0025_connections_play_a_chosen_challenge | Event
0026_participants_hold_a_word_of_a_phrase | Event
0027_stations_run_team_duels | Event
0028_taps_record_their_game | Event
0029_two_stations_run_the_relay | Event
0030_token_kinds_keep_write_time | Shared token kinds
0031_users_keep_an_avatar_look | Event
0032_a_tap_opens_a_seat_at_a_station | Event
0033_event_settings_keep_showcase_mode | Event
0034_hint_hunt_rounds_keep_hints_and_tries | Event
0035_event_settings_keep_enabled_modules | Event

## Portal

Portal owns every item below. This snapshot covers [DefaultStack.cs](https://github.com/GeeksHacking/portal/blob/d2eb782/GeeksHackingPortal.Infra/Stacks/DefaultStack.cs) and the workflows at `d2eb782`. Its Pulumi project is `hackomania-infra`, stack `production`. Keep the Google project `hackomania-event-portal`, state bucket `hackomania-pulumi-state`, `pulumi-deployer`, GitHub pool and provider, and `PULUMI_CONFIG_PASSPHRASE` configuration with Portal. The two mappings serve `hackomania-api.geekshacking.com` and `portal-api.geekshacking.com`.

The Portal operator rotates the eight Secret Manager entries below, updates consumers and retires superseded versions. Coordinate GitHub OAuth and Postmark changes with their issuers. Coordinate signing and encryption certificate rollover with OpenIddict key and token lifetimes. The database jobs read `ConnectionStrings__db` and `ConnectionStrings__openiddict`. Portal owns the application schema diff and apply, the OpenIddict migration `20260516121014_InitialCreate` and any future NFC ownership migration. No event applies them.

Pulumi type | Logical name
--- | ---
Repository | `hackomania-api-repo`
Account | `hackomania-api-sa`
Bucket | `hackomania-data-protection`
Account | `hackomania-api-deployer-sa`
SecretManager.Secret | `github-client-id`
SecretManager.Secret | `github-client-secret`
SecretManager.Secret | `tidb-connection-string`
SecretManager.Secret | `openiddict-tidb-connection-string`
SecretManager.Secret | `openiddict-signing-certificate-pfx`
SecretManager.Secret | `openiddict-encryption-certificate-pfx`
SecretManager.Secret | `openiddict-certificate-password`
SecretManager.Secret | `postmark-server-token`
SecretManager.SecretIamMember | `github-client-id-accessor`
SecretManager.SecretIamMember | `github-client-secret-accessor`
SecretManager.SecretIamMember | `tidb-connection-string-accessor`
SecretManager.SecretIamMember | `tidb-connection-string-deployer-accessor`
SecretManager.SecretIamMember | `openiddict-tidb-connection-string-accessor`
SecretManager.SecretIamMember | `openiddict-signing-certificate-pfx-accessor`
SecretManager.SecretIamMember | `openiddict-encryption-certificate-pfx-accessor`
SecretManager.SecretIamMember | `openiddict-certificate-password-accessor`
SecretManager.SecretIamMember | `openiddict-signing-certificate-pfx-deployer-accessor`
SecretManager.SecretIamMember | `openiddict-encryption-certificate-pfx-deployer-accessor`
SecretManager.SecretIamMember | `openiddict-certificate-password-deployer-accessor`
SecretManager.SecretIamMember | `openiddict-tidb-connection-string-deployer-accessor`
SecretManager.SecretIamMember | `postmark-server-token-accessor`
BucketIAMMember | `hackomania-data-protection-access`
ProjectIam.IAMMember | `hackomania-api-logging-writer`
ProjectIam.IAMMember | `hackomania-api-trace-agent`
ProjectIam.IAMMember | `hackomania-api-deployer-artifact-registry-writer`
ProjectIam.IAMMember | `hackomania-api-deployer-cloud-run-admin`
ProjectIam.IAMMember | `hackomania-api-deployer-service-account-user`
IAMBinding | `hackoamania-api-deployer-workload-identity-binding`
CloudRun.Service | `hackomania-api`
CloudRun.ServiceIamBinding | `hackomania-api-public-access`
CloudRunV1.DomainMapping | `hackomania-api-domain`
CloudRunV1.DomainMapping | `portal-api-domain`

Workflow | Portal job
--- | ---
deploy-api.yml | database-diff
deploy-api.yml | apply-database-changes
deploy-api.yml | build-and-deploy
deploy-infra.yml | build
test-api.yml | test
