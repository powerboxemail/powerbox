# Domains

powerbox handles mail for as many domains and subdomains as you connect. Each domain needs three things from Cloudflare:

| Step        | Cloudflare service   | What it does                                             |
| ----------- | -------------------- | -------------------------------------------------------- |
| **Receive** | Email Routing        | Accepts mail for the domain and hands it to the Worker   |
| **Send**    | Email Sending        | Signs (DKIM) and delivers replies from the domain        |
| **Protect** | DNS (DMARC, TLS-RPT) | Tells other servers how to trust and report on your mail |

The domain, or its parent zone, must be on one of your connected Cloudflare accounts. Domains on the account powerbox runs on work directly. Domains on other accounts go through a relay Worker; see [Multiple Cloudflare accounts](multiple-accounts.md).

## Connect a domain

1. Open **Settings → Domains → Connect**, or **Connect domain** in the inboxes menu beside Compose.
2. Enter `example.com` or a subdomain such as `mail.example.com`, and choose the Cloudflare account it lives on.
3. powerbox finds the zone (when it has an API token), checks DNS and opens the domain's setup page.

The setup page has four steps, each with a live status:

- **Receive mail:** MX and SPF records and Email Routing status.
- **Addresses:** a catch-all switch and the domain's addresses.
- **Send mail:** Email Sending status, bounce records and DKIM.
- **Protect your domain:** DMARC and SMTP TLS reporting.

Select the refresh button in the page header to check again at any time. DNS changes can take a few minutes to appear.

## Automatic setup

Add a `CF_API_TOKEN` Worker secret, or an API token on an extra account's page, and powerbox can make the Cloudflare changes for you. The setup page then shows buttons such as **Turn on Email Routing**, **Turn on sending**, **Add DMARC record** and **Publish TLS reporting**. Each address you create also gets a routing rule automatically.

Give the token access only to the zones you plan to connect, with these permissions:

- Zone → Zone → Read
- Zone → DNS → Edit
- Zone → Email Routing Rules → Edit
- Account → Email Sending → Edit

Permission names in the Cloudflare dashboard can change. Choose the closest match.

powerbox never overwrites DNS records. If an SPF, DMARC or TLS-RPT record already exists with a different value, it stops and asks you to review the record in Cloudflare.

## Manual setup

Without `CF_API_TOKEN`, powerbox checks public DNS and lists every record you need, each with a copy button. The records for `example.com` are:

| Purpose | Type | Name                               | Value                                                |
| ------- | ---- | ---------------------------------- | ---------------------------------------------------- |
| Receive | MX   | `example.com`                      | `route1.mx.cloudflare.net` (also `route2`, `route3`) |
| Receive | TXT  | `example.com`                      | `v=spf1 include:_spf.mx.cloudflare.net ~all`         |
| Send    | MX   | `cf-bounce.example.com`            | `route1.mx.cloudflare.net` (also `route2`, `route3`) |
| Send    | TXT  | `cf-bounce.example.com`            | `v=spf1 include:_spf.mx.cloudflare.net ~all`         |
| Send    | TXT  | `cf-bounce._domainkey.example.com` | DKIM key shown by Cloudflare                         |
| Protect | TXT  | `_dmarc.example.com`               | `v=DMARC1; p=none; rua=mailto:you@example.com;`      |

Cloudflare sets the MX priorities. The easiest way to add the receive and send records is to turn on **Email Routing** and **Email Sending** for the domain in the Cloudflare dashboard. Cloudflare then offers to add these records for you.

Then route mail to powerbox. Go to **Email Routing → Routing rules** and either:

- add a custom address rule for each powerbox address with the action **Send to a Worker → powerbox**, or
- set the **catch-all** action to **Send to a Worker → powerbox**.

For a domain on an extra account, choose that account's relay Worker (`powerbox-relay` by default) instead. The setup page names the right Worker.

## Addresses and catch-all

- **Add an address** under the domain's **Addresses** step. You can give it a sender name, which becomes the display name on outgoing mail.
- **Catch-all** accepts mail for any address at the domain. The first message to a new address creates it automatically, marked `catch-all`. Catch-all applies to a whole zone, so it's offered only for the zone's own domain, not for subdomains.
- **Turn an address off** to reject new mail to it and remove it from the From list. Its existing messages stay.

## Subdomains

Subdomains such as `mail.example.com` work like any other domain, with one exception. Cloudflare turns on Email Routing for a subdomain only in its dashboard: **example.com → Email → Email Routing → Settings → Subdomains**. powerbox links you there, then picks up the result when you check again. Sending, DMARC and addresses for a subdomain can still be automated.

Using a subdomain is a good way to try powerbox without changing where mail for your main domain goes.

## Moving a domain that already has mail

If your domain already receives mail elsewhere, for example Google Workspace or Fastmail, turning on Email Routing replaces its MX records and all new mail goes to powerbox. Before you switch:

1. Check the domain's current MX records in Cloudflare DNS.
2. Consider starting with a subdomain.
3. If you keep sending from another provider, merge the SPF records into one, for example `v=spf1 include:_spf.mx.cloudflare.net include:_spf.google.com ~all`. A domain may have only one SPF record.

The default DMARC record uses `p=none`, which only monitors. Once powerbox and any other senders pass DKIM, consider `p=quarantine` or `p=reject`.

## Disconnecting

**Disconnect** at the bottom of a domain's page turns off its addresses and stops new mail for them. Existing messages stay. powerbox leaves Cloudflare routing rules and DNS records unchanged, so remove them in the dashboard if you no longer need them. Connecting the domain again turns its manually created addresses back on.

## Status reference

| Status       | Meaning                                                            |
| ------------ | ------------------------------------------------------------------ |
| Ready        | Every check for the step passed                                    |
| Needs setup  | At least one check failed; follow the step's button or records     |
| Not verified | A check couldn't run, for example a DNS lookup failed; check again |
