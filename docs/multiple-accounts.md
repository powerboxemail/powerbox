# Multiple Cloudflare accounts

One Powerbox inbox can handle domains from any number of Cloudflare accounts. You set up every account from the Powerbox UI.

The account Powerbox runs on is the **main account**. It doesn't need any domains of its own. It holds Powerbox's UI, database, mail storage and encrypted credentials, and it connects to every other account.

Cloudflare limits where mail can go:

- Email Routing can hand a domain's mail only to a Worker on the **same account** as the domain.
- A Worker's Email Sending binding can send only from domains on **its own** account.

So each extra account runs a small **relay Worker**. It passes mail between that account and Powerbox over HTTPS. Powerbox deploys, updates and removes it for you.

```text
Account B: sender ──► Email Routing ──► relay Worker ──HTTPS, signed──► Powerbox (main account)
Main:      Powerbox ──HTTPS, signed──► relay Worker ──Email Sending──► recipient
```

Domains on the main account deliver straight to Powerbox, without a relay. A Worker can't call another Worker on its own account over the internet (Cloudflare error 1042), so Powerbox never puts a relay there.

## Add an account

1. Create an API token at <https://dash.cloudflare.com/profile/api-tokens>. Limit it to the account and the zones you'll connect, and give it these permissions:

   | Scope   | Permission          | Level | Used to                                    |
   | ------- | ------------------- | ----- | ------------------------------------------ |
   | Account | Workers Scripts     | Edit  | Deploy, update and remove the relay        |
   | Account | Account Settings    | Read  | Find the account the token belongs to      |
   | Account | Email Sending       | Edit  | Turn on sending for domains                |
   | Zone    | Zone                | Read  | Find your domains                          |
   | Zone    | Email Routing Rules | Edit  | Route addresses and catch-all to the relay |
   | Zone    | DNS                 | Edit  | Add mail records                           |

   Permission names in the Cloudflare dashboard can change. Choose the closest match.

2. Open **Settings → Cloudflare accounts → Add**, paste the token and select **Find accounts**. Powerbox lists the accounts the token can reach. The token isn't stored yet.
3. Choose the account and select **Deploy relay and connect**. Powerbox then:
   1. Checks that the token is active and can reach that account, and stores the token's expiry date.
   2. Creates a relay ID and a random 256-bit secret.
   3. Uploads the relay Worker. Its secrets are part of the same upload, so the code and its configuration go live together.
   4. Turns on the relay's `workers.dev` URL.
   5. Checks the connection both ways (see below). A new Worker can take a few seconds to answer, so Powerbox waits up to about 20 seconds.
4. Connect the account's domains. Select **Connect** on the account page, or choose the account in **Connect a domain**. Powerbox suggests the account's zones as you type.

If you pick the main account, Powerbox adds the token to the main account instead of deploying a relay.

### Checks

| Check             | What it proves                                                                   |
| ----------------- | -------------------------------------------------------------------------------- |
| API token         | The token is active, reaches the account and has Zone and Workers Scripts access |
| Relay             | The relay answered, and its signed reply shows it has the current secret         |
| Email Sending     | The relay has its Email Sending binding                                          |
| Powerbox address  | The relay delivers to this Powerbox's `BETTER_AUTH_URL`                          |
| Relay to Powerbox | The relay sent a signed test delivery back to Powerbox, and it was accepted      |

The API token check warns a week before the token expires. Replace the token on the account page before then. Removing the token isn't allowed for a relay Powerbox manages, because Powerbox needs it to update and remove the relay.

## Managing accounts

Each account page has:

- **Update / Deploy again**: uploads the relay this Powerbox ships. The page shows an update when a newer relay is available after you upgrade Powerbox.
- **Rotate secret**: creates a new secret and deploys the relay with it, without losing mail (see [Secret rotation](#secret-rotation)).
- **Fallback address**: an optional verified destination address in that account's Email Routing. When Powerbox can't take a message, the relay forwards it there. Saving it redeploys the relay.
- **Remove**: works only after you disconnect the account's domains. Powerbox deletes the relay Worker from Cloudflare, then deletes the account and its credentials. If Cloudflare refuses the delete, the account is still removed. The leftover Worker can't deliver anything, because its secret no longer matches. Powerbox tells you so you can delete it by hand.
- **Activity**: the last 20 changes to the account, such as deploys, updates, rotations and token changes, with who made them.

Powerbox only overwrites or deletes a Worker it deployed itself. It tags each relay with `powerbox-relay-<id>`. If a Worker with the relay's name already exists without that tag, Powerbox stops and asks you to choose another name under **Advanced**.

## Deploy a relay yourself

If you'd rather not give Powerbox a token with Workers access, select **Deploy the relay yourself** when adding the account.

1. The account page shows a settings file. Save it in your Powerbox checkout as `apps/relay/.env.<name>`, for example `apps/relay/.env.acme`:

   ```sh
   CLOUDFLARE_API_TOKEN=          # Wrangler token for account B
   CLOUDFLARE_ACCOUNT_ID=         # account B's ID

   RELAY_WORKER=powerbox-relay
   RELAY_ID=…                     # from Powerbox
   RELAY_SECRET=…                 # from Powerbox
   POWERBOX_URL=https://inbox.example.com

   FALLBACK_FORWARD=              # optional
   ```

   Fill in the two `CLOUDFLARE_*` values yourself. The token needs Workers Scripts edit access on account B. The file is git-ignored. Keep it private, because the secret lets a relay deliver mail into your inbox.

2. From the repository root, run `npm run relay:deploy -- acme`. Add `--dry-run` to check the file first. The script deploys the Worker, uploads its secrets and prints its URL.
3. Paste the URL into **Connect** on the account page and select **Save and check**.

To update a relay you deployed yourself, run the same command again after upgrading Powerbox. Run any Wrangler command against it with `npm run relay -- <name> <args>`. For example, `npm run relay -- acme tail` streams its logs.

If you add a token to such an account later, the account page offers **Deploy relay**, and Powerbox takes over from then on.

## How it stays reliable

### Receiving

- Powerbox stores each message under a hash of its bytes. A retried delivery never creates a duplicate.
- The relay retries short outages itself: three attempts with a growing pause between them.
- If Powerbox refuses a message for good, for example an unknown mailbox, the relay rejects it and the sender gets a bounce.
- If Powerbox still can't be reached:
  - With a fallback address, the relay forwards the message there.
  - Without one, the relay fails the delivery in Email Routing. Cloudflare doesn't document whether the sending server then retries, so set a fallback if losing a message during an outage matters to you.
- Mail for a domain is accepted only through the account that owns it. A relay can't deliver mail for another account's domains, and the main account's email handler can't deliver mail for a relay account's domains.

### Sending

- Powerbox never retries a send by itself. The one exception is safe: if the relay refuses the signature during a secret rotation, it did nothing, so Powerbox repeats the request once with the previous secret.
- Powerbox checks the signature on every relay answer. A send counts as sent only when the relay answers with a valid signature and a message ID.
- Sometimes the relay can be sure nothing went out, for example when its binding is missing or it rejected the signature. Powerbox then releases the send, keeps your draft and says **Not sent**, so you can fix the problem and send again.
- If the result is unclear, for example a timeout or an error from Cloudflare, the message stays in **Outbox**. Check the activity log on account B before you send it again.

### Cloudflare API calls

- Every call has a 20-second timeout.
- Reads and idempotent writes (`GET`, `PUT`, `DELETE`) retry twice on rate limits, server errors and network failures. Creating something (`POST`) never retries, so nothing is created twice.
- Changes to one account are serialized with a lease, so two tabs can't deploy or rotate at the same time.

### Secret rotation

Rotation never drops mail:

1. Powerbox creates a new secret and keeps the old one as the previous secret.
2. Until the relay answers with the new secret, Powerbox accepts both.
   - A managed relay gets the new secret right away.
   - A relay you deploy yourself keeps working on the old secret until you redeploy it.
3. Once a signed health check proves the relay has the new secret, the old one keeps working for 15 more minutes, for deliveries already in flight. After that it is erased.

## Security

- Every request in either direction is signed with HMAC-SHA256. The signature covers:
  - the method and path
  - the relay ID
  - a timestamp, which must be within 5 minutes
  - a random nonce
  - the envelope sender and recipient
  - a SHA-256 of the body
- Relay answers are signed too, and bound to the request's nonce, so a forged or replayed answer is never trusted.
- Powerbox encrypts relay secrets and API tokens with AES-256-GCM before storing them in D1. Each value is bound to its row and column, so a ciphertext can't be moved to another account. The key is derived from `VAULT_KEY`, or from `BETTER_AUTH_SECRET` when `VAULT_KEY` isn't set. See [Configuration](configuration.md#worker-variables).
- Tokens are sent only in the `Authorization` header to `api.cloudflare.com`. They never appear in responses, logs or error messages, and the UI never shows a saved token again.
- Only the owner can manage accounts. Every change requires a session and a same-origin request, and is recorded in the account's activity log.
- One Cloudflare account can be connected to Powerbox only once.
- The relay stores no mail and logs no message content.
- The relay accepts at most 8 MiB per message, matching Powerbox's limit.
