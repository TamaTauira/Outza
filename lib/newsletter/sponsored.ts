/**
 * The digest's paid-placement section, named once for every surface that
 * renders or previews it: the email itself (lib/newsletter/render.ts),
 * the /pricing sample and the promoter builder preview. The wording is
 * the email's own — a preview that invented a different section name or
 * label would promise a placement the email does not carry.
 */
export const SPONSORED_SECTION_HEADING = 'From a promoter'
export const SPONSORED_BADGE = 'SPONSORED'
export const SPONSORED_NOTE = 'Paid placement from the organiser'
export const SPONSORED_TEXT_HEADING = 'FROM A PROMOTER - SPONSORED (paid placement)'

/** Paid slots per issue. lib/newsletter/rank.ts MAX_SPONSORED reads this. */
export const SPONSORED_SLOT_LIMIT = 2
