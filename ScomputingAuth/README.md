# Scomputing ID and Tweedle

This Node.js service hosts the shared Scomputing ID pages, Scoin wallet/admin tools, and the Tweedle web app on one origin. Using one origin keeps account sessions HttpOnly and allows the browser to authenticate chat requests without sharing cookies across unrelated hosted domains.

## Run locally

1. Install Node.js 22.13 or newer.
2. From this folder, run `node server.js`. Alternatively, from `C:\Scomputing\Tweedle`, run `npm start`.
3. Open `http://127.0.0.1:3200` to sign up or sign in.
4. Open `http://127.0.0.1:3200/tweedle` to use Tweedle.

SQLite stores accounts, sessions, the Scoin ledger, communities, memberships, and messages in `data/scomputing.sqlite`. Set `SCOMPUTING_AUTH_DATA_DIR` to use a different local or mounted data directory. The service uses Node.js built-ins only.

## Scoin administration

Set `SCOMPUTING_AUTH_ADMIN_EMAILS` to a comma-separated allowlist of owner email addresses before starting the service. Create an account with an allowlisted address, sign in, and open `/admin`. The page supports one-time code batches, admin-only Scoin gifts, catalog pricing, account balance lookup, and an audit log. Users can redeem codes and spend Scoin on fixed-duration passes or permanent catalog items. User-to-user transfers, cash-out, and real-money top-ups are disabled.

## Tweedle messaging

Tweedle supports authenticated direct text conversations between existing accounts, invite-only communities, persisted message history, and live updates through server-sent events. A member must belong to a conversation to view or send its messages. SQLite is suitable only for a single running instance; the Render Blueprint configures one instance and a persistent disk.

Messages are stored as plaintext and are **not end-to-end encrypted**. Do not send sensitive information. File sharing, stories, voice/video calls, public community discovery, read receipts, email verification/recovery, abuse and rate controls, and multi-instance scaling remain unfinished. The service is not ready for public launch until these gaps are addressed and an independent security review is complete.

## Hosting and security

`../render.yaml` describes a free Render web service using temporary storage. The instance may sleep, and its SQLite database can be lost after a restart or redeploy. The Blueprint has not been applied and the service has not been deployed.

The local account system is not OIDC and is not suitable for separate app domains. Hosting the web apps under this service's one origin is the current integration path. A future multi-domain Scomputing login needs a standard authorization-code + PKCE identity provider. Back up the mounted database, configure the admin email allowlist, and complete email verification/recovery, abuse protections, monitoring, and security review before a public launch. Real-money Scoin purchases must remain disabled until a licensed checkout provider and legal review are in place.

## Tests

Run `node --test` to exercise account signup/login, session and origin checks, Scoin administration, chat membership, direct and community messages, live event delivery, and the same-origin Tweedle route.
