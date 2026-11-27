# Shared libraries and project copies

A team can publish reusable assets, Skills and project copies to a configured SMB share. Local work and shared versions have separate identities. Project handoff verifies file hashes before restoring an independent copy at the destination.

Configure the location locally and use credentials for a share you control. The exported source does not include a mounted share, a team library or project backups. See [production storage](../src/main/production/handlers/storage.ts).
