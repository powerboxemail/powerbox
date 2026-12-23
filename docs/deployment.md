# Deploy to Cloudflare

powerbox deploys as one Cloudflare Worker with a D1 database, a private R2 bucket and an Email Sending binding. [Powerapps](powerapps.md) add Workers AI, a Vectorize index, a queue and the Worker Loader, which needs the Workers Paid plan. powerbox deploys on the Free plan too, with apps turned off. Every command below runs from the repository root.

## 1. Connect Wrangler to your account

powerbox runs Wrangler through `npm run wrangler`. That command uses the Wrangler version pinned in the project and reads its credentials from `apps/web/.env.cloudflare`. It does not use a global install or a browser login.

```sh
cp apps/web/.env.cloudflare.example apps/web/.env.cloudflare
```

Fill in `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Create the token at <https://dash.cloudflare.com/profile/api-tokens>, with edit access to Workers Scripts, D1, Workers R2 Storage, Email Sending, Queues and Vectorize. Then confirm it works:

```sh
npm run wrangler -- whoami
```

## 2. Create the storage

```sh
npm run wrangler -- d1 create powerbox
npm run wrangler -- r2 bucket create powerbox-mail
npm run wrangler -- queues create powerbox-apps
npm run wrangler -- vectorize create powerbox-knowledge --dimensions=1024 --metric=cosine
```

Copy the `database_id` that D1 prints into the `DB` binding in `apps/web/wrangler.jsonc`. Keep the R2 bucket private. powerbox serves attachments only to a signed-in owner.

The queue carries app work that shouldn't hold up mail, and the Vectorize index holds app knowledge. Its 1,024 dimensions match the default embedding model, `@cf/baai/bge-m3`. Apps run in Dynamic Workers, which need the [Workers Paid plan](https://developers.cloudflare.com/workers/platform/pricing/). On the Free plan, `npm run deploy` notices that Cloudflare refused the Worker Loader and deploys again without it, so powerbox handles mail as usual with apps turned off. Upgrade and deploy again to turn them on.

## 3. Set the public configuration

Add a `vars` block to `apps/web/wrangler.jsonc`:

```jsonc
"vars": {
  "BETTER_AUTH_URL": "https://inbox.example.com",
  "OWNER_EMAIL": "you@example.com",
  "WORKER_NAME": "powerbox"
}
```

- `BETTER_AUTH_URL` is the exact HTTPS origin where you will open the app. powerbox rejects changes that come from any other origin.
- `OWNER_EMAIL` is the only address allowed to claim and sign in to the workspace.
- `WORKER_NAME` must match the Worker's `name`. Routing rules send mail to this name.

## 4. Push secrets

```sh
cp apps/web/.env.secrets.example apps/web/.env.secrets
```

Generate `BETTER_AUTH_SECRET` and `SETUP_KEY` separately, each at least 32 random bytes, for example with `openssl rand -hex 32`. Add `CF_API_TOKEN` too if you want powerbox to configure domains for you (see [Domains](domains.md#automatic-setup)). Then upload:

```sh
npm run secrets:push -- --dry-run   # lists the names only
npm run secrets:push
```

`secrets:push` uploads every non-empty value in one request. It skips `CLOUDFLARE_*` keys so your deploy credentials stay local. Point it at another file with `npm run secrets:push -- path/to/file.env`.

Keep `BETTER_AUTH_SECRET` stable. Changing it signs everyone out.

## 5. Migrate and deploy

```sh
npm run db:remote
npm run deploy
```

Attach your hostname to the Worker as a custom domain (Workers & Pages → powerbox → Settings → Domains & Routes), or use the exact `workers.dev` URL as `BETTER_AUTH_URL`.

## 6. Claim the workspace

Open `https://your-host/setup` and sign up with `OWNER_EMAIL` and the setup key. The sign-in page doesn't link to it. Once the owner account exists, `/setup` closes and the server refuses any further sign-up.

Keep the setup key: it's also how you reset a forgotten password (**Forgot password?** on the sign-in page). Resetting signs out every device. If you'd rather not keep it, delete it, and set a new one when you need to recover:

```sh
npm run wrangler -- secret delete SETUP_KEY
npm run wrangler -- secret put SETUP_KEY   # later, to reset your password
```

Only someone who can change your Worker's secrets can set one, so recovery stays with whoever controls the deployment.

## 7. Connect your domains

Open **Settings → Domains → Connect** and follow [the domains guide](domains.md). For domains on other Cloudflare accounts, first add each account under **Settings → Cloudflare accounts**. powerbox deploys a relay to each one. See [Multiple Cloudflare accounts](multiple-accounts.md). The main account doesn't need any domains of its own.

## 8. Verify end to end

Use addresses you control:

1. Send a message with an attachment to a powerbox address and confirm it arrives.
2. Reply, and check the thread from the outside mailbox.
3. Confirm delivery under **Email → Email Sending → Activity** in the Cloudflare dashboard.

Cloudflare describes Email Sending as built for transactional mail, and the free plan only delivers to verified destination addresses. Check the [Email Service FAQ](https://developers.cloudflare.com/email-service/reference/faq/) and [plans](https://developers.cloudflare.com/email-service/) to confirm they cover your use.

## Updating

Pull the latest code, then run:

```sh
npm ci
npm run db:remote
npm run deploy
```

Run migrations before deploying, so the new code always finds the columns it expects. If you use extra Cloudflare accounts, open each account page and select **Update** when powerbox offers a newer relay. For relays you deploy yourself, run `npm run relay:deploy -- <name>` again.
