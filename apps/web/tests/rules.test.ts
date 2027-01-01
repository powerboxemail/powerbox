import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ingest } from '../src/server/mail'
import {
  createRule,
  deleteRule,
  listRules,
  runRuleOnExisting,
  updateRule,
} from '../src/server/rules'
import { rawMail, seedMailbox, setup } from './apps-harness'

const ME = 'hello@example.com'

test('built-in inbox rules run on ingest without Powerapps, respect stopProcessing, and run retroactively', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    await h.db.run(
      "INSERT INTO addresses(address,created_by,created_at,source) VALUES ('billing@example.com','test',1,'manual')",
    )

    // Rule 1: Stripe receipts -> archive, label 'receipts', mark read, stop processing.
    const receipts = await createRule(
      h.db,
      {
        name: 'Stripe receipts',
        matchFrom: '@stripe.com',
        matchSubject: 'Receipt',
        actionFolder: 'archive',
        actionLabel: 'receipts',
        actionMarkRead: true,
        stopProcessing: true,
      },
      'owner@example.com',
    )
    // Rule 2: Would star everything from stripe, but Rule 1 stops processing first.
    const starStripe = await createRule(
      h.db,
      {
        name: 'Star Stripe',
        matchFrom: '@stripe.com',
        actionStar: true,
      },
      'owner@example.com',
    )
    // Rule 3: Scoped to billing@example.com with attachments -> star + label 'invoices' + assign.
    await createRule(
      h.db,
      {
        name: 'Billing PDFs',
        address: 'billing@example.com',
        matchHasAttachment: true,
        actionLabel: 'invoices',
        actionStar: true,
        actionAssign: 'finance@example.com',
      },
      'owner@example.com',
    )

    assert.equal((await listRules(h.db)).length, 3)

    // Ingest without apps runtime (`undefined`): built-in rules still run.
    await ingest(
      h.env,
      {
        from: 'receipts@stripe.com',
        to: ME,
        raw: rawMail({
          from: 'receipts@stripe.com',
          subject: 'Your Stripe Receipt #42',
          messageId: '<stripe-1@stripe.com>',
          text: 'Paid $20',
        }),
      },
      'home',
      undefined,
      h.db,
    )
    const [m1] = await h.db.all<{
      id: string
      folder: string
      unread: number
      starred: number
    }>("SELECT id,folder,unread,starred FROM messages WHERE subject='Your Stripe Receipt #42'")
    assert.equal(m1.folder, 'archive')
    assert.equal(m1.unread, 0)
    assert.equal(m1.starred, 0, 'stopProcessing prevented Rule 2 from running')
    const labels1 = await h.db.all<{ label: string }>(
      'SELECT label FROM message_labels WHERE message_id=?',
      m1.id,
    )
    assert.deepEqual(
      labels1.map((l) => l.label),
      ['receipts'],
    )

    // Domain match must not match lookalike domains like @notstripe.com.
    await ingest(
      h.env,
      {
        from: 'receipts@notstripe.com',
        to: ME,
        raw: rawMail({
          from: 'receipts@notstripe.com',
          subject: 'Your Stripe Receipt #99',
          messageId: '<fake@notstripe.com>',
          text: 'Fake',
        }),
      },
      'home',
      undefined,
      h.db,
    )
    const [fake] = await h.db.all<{ folder: string; unread: number }>(
      "SELECT folder,unread FROM messages WHERE subject='Your Stripe Receipt #99'",
    )
    assert.equal(fake.folder, 'inbox')
    assert.equal(fake.unread, 1)

    // Scoped attachment rule triggers on billing@example.com with attachment.
    const boundary = 'pb-rule-att'
    const withPdf = new TextEncoder().encode(
      [
        'From: vendor@acme.example',
        'To: billing@example.com',
        'Subject: April Invoice',
        'Message-ID: <inv-1@acme.example>',
        'MIME-Version: 1.0',
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Attached.',
        `--${boundary}`,
        'Content-Type: application/pdf; name="april.pdf"',
        'Content-Disposition: attachment; filename="april.pdf"',
        'Content-Transfer-Encoding: base64',
        '',
        btoa('%PDF-1.4'),
        `--${boundary}--`,
        '',
      ].join('\r\n'),
    )
    await ingest(
      h.env,
      { from: 'vendor@acme.example', to: 'billing@example.com', raw: withPdf },
      'home',
      undefined,
      h.db,
    )
    const [inv] = await h.db.all<{
      id: string
      thread_id: string
      folder: string
      starred: number
    }>("SELECT id,thread_id,folder,starred FROM messages WHERE subject='April Invoice'")
    assert.equal(inv.folder, 'inbox')
    assert.equal(inv.starred, 1)
    const [assigned] = await h.db.all<{ assignee_email: string }>(
      'SELECT assignee_email FROM thread_assignments WHERE thread_id=?',
      inv.thread_id,
    )
    assert.equal(assigned?.assignee_email, 'finance@example.com')

    // Disabling a rule prevents it from matching future mail; runRuleOnExisting applies retroactively.
    await updateRule(h.db, receipts.id, { enabled: false })
    const res = await runRuleOnExisting(h.db, starStripe.id, 'owner@example.com')
    assert.equal(res.matched, 1)
    const [m1After] = await h.db.all<{ starred: number }>(
      'SELECT starred FROM messages WHERE id=?',
      m1.id,
    )
    assert.equal(m1After.starred, 1)

    await deleteRule(h.db, starStripe.id)
    assert.equal((await listRules(h.db)).length, 2)
  } finally {
    h.file.close()
  }
})

test('inbox rules enforce mailbox access scope for non-workspace-wide members', async () => {
  const h = setup()
  try {
    await seedMailbox(h.db)
    const restricted = {
      unrestricted: false,
      workspaceWide: false,
      read: new Set(['support@example.com']),
      write: new Set(['support@example.com']),
      send: new Set(['support@example.com']),
      primary: 'support@example.com',
      wildcards: { all: false, domains: new Set<string>() },
    }
    await assert.rejects(
      createRule(
        h.db,
        { name: 'Global', matchFrom: '@foo.com', actionMarkRead: true },
        'member@example.com',
        restricted,
      ),
      /Choose one of your mailboxes/,
    )
    await assert.rejects(
      createRule(
        h.db,
        {
          name: 'Other mailbox',
          address: ME,
          matchFrom: '@foo.com',
          actionMarkRead: true,
        },
        'member@example.com',
        restricted,
      ),
    )
    const scoped = await createRule(
      h.db,
      {
        name: 'Support auto-label',
        address: 'support@example.com',
        matchSubject: 'Urgent',
        actionLabel: 'urgent',
      },
      'member@example.com',
      restricted,
    )
    assert.equal(scoped.address, 'support@example.com')
    assert.deepEqual(
      (await listRules(h.db, restricted)).map((r) => r.id),
      [scoped.id],
    )
  } finally {
    h.file.close()
  }
})
