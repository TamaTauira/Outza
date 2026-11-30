import { EMAIL_C, emailBodyCell, emailButton, emailDocument, emailLink, emailPanel, emailSenderLine } from '@/lib/email-brand'
import { escapeHtml } from '@/lib/email'
import { siteUrl } from '@/lib/site-url'

export type DigestMailItem = {
  summary: string
  approveUrl: string
  declineUrl: string
}

export type DigestBotSummary = {
  total: number
  lines: { label: string; count: number }[]
  sample: { label: string; subject?: string | null; reason: string }[]
  adminUrl: string
}

/** One Monday email. The caller skips the send when nothing is waiting and the bots handled nothing. */
export function digestEmail(input: { items: DigestMailItem[]; handled: number; extra: number; undoUrl: string; notes?: string[]; botSummary?: DigestBotSummary }): { subject: string; html: string; text: string } {
  const count = input.items.length + input.extra
  const noun = count === 1 ? 'item' : 'items'
  const verb = count === 1 ? 'needs' : 'need'
  const subject = count === 0 && input.botSummary && input.botSummary.total > 0
    ? `VibePeep approvals: bots handled ${input.botSummary.total} this week — nothing waiting`
    : `VibePeep approvals: ${count} ${noun} ${verb} you`
  const blocks = input.items.map((item) => emailPanel(`
      <p class="tx" style="margin:0 0 14px;white-space:pre-wrap;color:${EMAIL_C.ink};">${escapeHtml(item.summary)}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td style="padding-right:8px;">${emailButton(item.approveUrl, 'Approve')}</td>
        <td>${emailButton(item.declineUrl, 'Decline', 'secondary')}</td>
      </tr></table>`)).join('')
  const more = input.extra > 0
    ? `<p class="mu" style="color:${EMAIL_C.muted};">And ${input.extra} more on the Operations page.</p>`
    : ''
  const notes = (input.notes ?? []).length
    ? `<p class="tx" style="margin:16px 0 0;color:${EMAIL_C.ink};"><strong>Major dependency updates</strong> stay open for you.</p><ul>${(input.notes ?? []).map((note) => `<li class="tx">${escapeHtml(note)}</li>`).join('')}</ul>`
    : ''
  const home = siteUrl()
  const handledLine = `Bots handled ${input.handled} item${input.handled === 1 ? '' : 's'} this week.`
  const summary = input.botSummary && input.botSummary.total > 0 ? input.botSummary : null
  const summaryHtml = summary
    ? `<h3 class="tx" style="margin:20px 0 8px;font-size:16px;font-weight:800;color:${EMAIL_C.ink};">What the bots decided</h3>
    <ul style="margin:0 0 4px;padding-left:18px;">${summary.lines.map((line) => `<li class="tx" style="color:${EMAIL_C.ink};">${escapeHtml(line.label)}: ${line.count}</li>`).join('')}</ul>
    ${summary.sample.length ? `<p class="tx" style="margin:12px 0 8px;color:${EMAIL_C.ink};"><strong>Spot-check sample</strong> — a random few of those decisions. Anything look wrong, undo it from the Operations page.</p>${summary.sample.map((card) => emailPanel(`${card.subject ? `<p class="tx" style="margin:0 0 6px;color:${EMAIL_C.ink};"><strong>${escapeHtml(card.subject)}</strong></p>` : ''}<p class="tx" style="margin:0 0 6px;color:${EMAIL_C.ink};">${escapeHtml(card.label)}</p><p class="tx" style="margin:0;white-space:pre-wrap;color:${EMAIL_C.ink};">${escapeHtml(card.reason)}</p>`)).join('')}<p class="tx" style="margin:0 0 4px;">${emailLink(summary.adminUrl, 'Review the sample in Operations')}</p>` : ''}`
    : ''
  const summaryText = summary
    ? [
      'What the bots decided',
      ...summary.lines.map((line) => `${line.label}: ${line.count}`),
      ...(summary.sample.length
        ? ['Spot-check sample (undo any of these from the Operations page):', ...summary.sample.map((card) => `${card.subject ? `${card.subject} — ` : ''}${card.label} — ${card.reason}`), `Operations: ${summary.adminUrl}`]
        : []),
    ]
    : []
  const html = emailDocument({
    title: subject,
    preheader: `${count} waiting. ${handledLine}`,
    banner: 'ops-digest',
    homeHref: home,
    reason: 'Each link works once and expires in 14 days. A decision can be undone for 30 days.',
    rows: emailBodyCell(`<h2 class="tx" style="margin:0 0 8px;font-size:20px;line-height:1.25;font-weight:800;color:${EMAIL_C.ink};">Approvals for this week</h2>
    <p class="tx" style="margin:0 0 16px;color:${EMAIL_C.ink};">${handledLine} ${emailLink(input.undoUrl, 'Undo a decision')}.</p>
    ${summaryHtml}${blocks}${more}${notes}`),
  })
  const text = [
    subject,
    '',
    handledLine,
    `Undo a decision: ${input.undoUrl}`,
    ...summaryText,
    ...input.items.map((item) => `${item.summary}\nApprove: ${item.approveUrl}\nDecline: ${item.declineUrl}`),
    input.extra > 0 ? `And ${input.extra} more on the Operations page.` : '',
    ...(input.notes ?? []),
    emailSenderLine(),
  ].filter(Boolean).join('\n\n')
  return { subject, html, text }
}
