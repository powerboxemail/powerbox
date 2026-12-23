# Open source and powerbox cloud

powerbox comes in two forms that share the same inbox:

- **powerbox** is this repository: free, Apache 2.0, and self-hosted on your own Cloudflare account.
- **powerbox cloud** is the hosted service we run at [powerbox.email](https://powerbox.email). It's in early access, with a waitlist.

powerbox cloud isn't a fork. It builds the code in this repository and adds what a hosted service needs.

## How we decide

Everything one person needs for great email on their own domains belongs here. What comes from us running powerbox for many people belongs in powerbox cloud. We don't hold back quality, security or data export to make the hosted version look better.

## What's in each

| Area           | powerbox (open source)                                                                           | powerbox cloud adds                                            |
| -------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| **Inbox**      | All of it: reading, writing, search, quick actions, snooze, send later, themes, shortcuts        | Nothing                                                        |
| **Domains**    | As many domains and addresses as you like, with catch-all, on your own Cloudflare accounts       | Records and sending we manage, for domains at any registrar    |
| **Your data**  | In your own D1 database and R2 bucket, with import and export                                    | Hosting, with the same import and export                       |
| **Security**   | Sanitized mail, tracker blocking, guarded sends and an audit log                                 | Separate storage and keys for every workspace                  |
| **API**        | API keys, webhooks, the SDK, the CLI and the MCP server                                          | The same, hosted                                               |
| **Apps**       | The runtime, the built-in apps and the builder, on your own Workers AI (preview, off by default) | The same, on our AI                                            |
| **People**     | One owner                                                                                        | Workspaces with members, invitations, roles and shared inboxes |
| **Running it** | A setup command, diagnostics and these docs                                                      | Accounts, billing, monitoring and protection from abuse        |

Some of the cloud's parts are still being built or are off during early access.

## Teams

Self-hosted powerbox has one owner. Working with other people needs accounts, invitations, roles and recovery that someone has to run, so it's part of powerbox cloud.

The code for assigning conversations is in this repository because the hosted version uses the same screens. With one owner there's nobody to assign to, so a self-hosted inbox doesn't show it.

## Where the code splits

The two meet at one seam, the [edition](architecture.md#editions). It decides which workspace a request belongs to, who's signed in, and what limits apply. This repository includes the self-hosted edition, which has one owner, one workspace and no limits. Code here never depends on the hosted edition, and pull requests are held to the same rule.

When the hosted version needs powerbox to behave differently, the general hook is added here, and only the hosted part stays private.
