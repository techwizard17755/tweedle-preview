# Tweedle

Tweedle is the Scomputing messaging app. The web client is served by the Scomputing ID service so account cookies and authenticated chat requests stay on one origin.

## Run locally

Requirements: Node.js 22.13 or newer.

From this folder, run `npm start`, then open `http://127.0.0.1:3200`. Create or sign in to a Scomputing ID, then open Tweedle at `http://127.0.0.1:3200/tweedle`. The combined service stores accounts, sessions, Scoin, conversations, and messages in `ScomputingAuth/data/scomputing.sqlite` unless `SCOMPUTING_AUTH_DATA_DIR` is set.

## What works

- Account-authenticated direct messages between existing Scomputing ID members.
- Invite-only communities with owner-managed membership.
- Persistent text message history in SQLite.
- Live message and conversation updates over server-sent events.
- Theme preferences and the responsive web interface.

## Important limitations

This is an early service build, not a finished public launch. Messages are stored as plaintext on the service and are **not end-to-end encrypted**. Do not send sensitive information. File sharing, stories, voice/video calls, public community discovery, read receipts, email verification/recovery, abuse and rate controls, and multi-instance scaling are not implemented. Do not expose it publicly until those gaps are addressed and a security review is complete.

The Render Blueprint at the workspace root configures a free web service with temporary SQLite storage. The service can sleep, and account/message data may be lost when it restarts or is redeployed. This is an unreliable preview, not durable hosting. It has not yet been connected to a Render account or deployed.
