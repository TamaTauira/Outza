/**
 * Outbound-link safety, shared by every surface that renders or
 * stores a user/organiser-supplied URL (RED #788 H4/M6): the app
 * payload builders, the web venue/organiser/Local pages, and the
 * write doors that accept these fields. One judgement at write
 * and at render, so a stored javascript:/redirector/profile-
 * impersonating value can neither land nor leave.
 */

/**
 * Private / non-routable host judgement (RED #789 Low): a stored
 * link to localhost, a LAN address, cloud metadata or a
 * .local/.internal name is never a public website, however it is
 * spelled — dotted, decimal/octal/hex integer, or IPv6 literal.
 * URL parsing normalises integer IPv4 forms to dotted quad, so
 * the range checks below see the canonical address.
 */
function isPrivateIpv4(parts: number[]): boolean {
  const [a, b, c] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64/10
  if (a === 169 && b === 254) return true // link-local + metadata
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0) return true // 192.0.0/24 + TEST-NET-1 192.0.2/24
  if (a === 192 && b === 88 && c === 99) return true // 6to4 relay anycast (deprecated)
  if (a === 198 && (b === 18 || b === 19)) return true // benchmarking
  if (a === 198 && b === 51 && c === 100) return true // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true // TEST-NET-3
  if (a >= 224) return true // multicast 224/4 + reserved 240/4
  return false
}

export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '').split('%')[0]
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
    || host.endsWith('.internal') || host.endsWith('.intranet') || host.endsWith('.home')
    || host.endsWith('.lan') || host.endsWith('.corp')) return true
  if (host.includes(':')) {
    // IPv6, expanded to 8 groups so mapped/compatible/NAT64
    // spellings judge by the embedded IPv4 (RED #790 M8).
    const tail = host.match(/(\d+\.\d+\.\d+\.\d+)$/)
    let groups: number[] = []
    const body = tail ? host.slice(0, host.length - tail[1].length).replace(/:$/, '') : host
    const [left, right] = body.split('::')
    const leftGroups = left ? left.split(':').filter(Boolean).map((g) => parseInt(g, 16)) : []
    const rightGroups = right ? right.split(':').filter(Boolean).map((g) => parseInt(g, 16)) : []
    const tailGroups = tail ? (() => { const q = tail[1].split('.').map(Number); return [(q[0] << 8) | q[1], (q[2] << 8) | q[3]] })() : []
    const missing = 8 - leftGroups.length - rightGroups.length - tailGroups.length
    groups = body.includes('::')
      ? [...leftGroups, ...Array(Math.max(missing, 0)).fill(0), ...rightGroups, ...tailGroups]
      : [...leftGroups, ...tailGroups]
    if (groups.length !== 8 || groups.some((g) => !Number.isFinite(g) || g < 0 || g > 0xffff)) return true
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
    if (groups.every((g) => g === 0)) return true // ::
    if (groups.slice(0, 7).every((g) => g === 0) && g7 === 1) return true // ::1
    if ((g0 & 0xffc0) === 0xfe80) return true // link-local fe80::/10
    if ((g0 & 0xfe00) === 0xfc00) return true // ULA fc00::/7
    if ((g0 & 0xff00) === 0xff00) return true // multicast ff00::/8
    if (g0 === 0x2001 && g1 === 0x0db8) return true // documentation 2001:db8::/32
    if ((g0 & 0xfffe) === 0x3ffe && g1 === 0) return true // documentation 3fff::/20 (approx /16+)
    if (g0 === 0x3fff) return true // documentation 3fff::/20
    if (g0 === 0x5f00) return true // SRv6 SIDs 5f00::/16, never a public website
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true // discard 100::/64
    if (g0 === 0x2001 && g1 === 0x0002) return true // benchmarking 2001:2::/48
    if ((g0 & 0xfff0) === 0x2001 && (g1 & 0xfff0) === 0x0010) return true // ORCHID (approx)
    if ((g0 & 0xffc0) === 0xfec0) return true // site-local (deprecated)
    const embedded = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]
    // v4-mapped ::ffff:a.b.c.d and v4-compatible ::a.b.c.d
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
      // Mapped/compatible forms are encoded addresses, never a
      // public website spelling — refuse whole (RED 791 M8).
      return true
    }
    // NAT64 well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48
    // embed the IPv4 (RED 791 M8); a private embedded address is
    // private however it is wrapped.
    if (g0 === 0x0064 && g1 === 0xff9b) {
      // Well-known NAT64 is 64:ff9b::/96 exactly (RED 793 M9):
      // groups 2-5 zero, embedded IPv4 in the last 32 bits.
      // Any other 64:ff9b form is an encoded address spelling,
      // never a public website host.
      if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isPrivateIpv4(embedded)
      return true
    }
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 1) return true // local-use NAT64 /48, never a public website
    // Teredo 2001:0000::/32: the client IPv4 is XOR-obfuscated
    // in the last 32 bits; judge the decoded address, and refuse
    // the tunnel form outright for a public website link.
    if (g0 === 0x2001 && g1 === 0x0000) return true
    // 6to4 2002::/16 embeds the IPv4 in groups 1-2.
    if (g0 === 0x2002) return isPrivateIpv4([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff])
    return false
  }
  const parts = host.split('.')
  if (parts.length === 4 && parts.every((part) => /^\d+$/.test(part))) {
    return isPrivateIpv4(parts.map(Number))
  }
  // A bare integer / hex host is an encoded address, never a name.
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/.test(host)) return true
  return false
}

/** Only http(s) links leave; a stored javascript:/data: value becomes null. */
export function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  // A backslash anywhere is refused: browsers read /\host and
  // https:\\host as protocol-relative / host-swapping spellings,
  // so no legitimate stored link needs one.
  if (/[\\\s\u0000-\u001f\u007f]/.test(trimmed)) return null
  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL
    try { url = new URL(trimmed) } catch { return null }
    if (url.username || url.password) return null
    // Ports (RED 793 M9): a public venue/ticket site on :8443
    // is legitimate; port 0 and privileged/service ports
    // (22 ssh, 25 smtp, 53, 111, 389, 445, 3306, 5432, 6379,
    // 9200, 27017...) are never a public website door.
    if (url.port) {
      const port = Number(url.port)
      const servicePorts = new Set([0, 21, 22, 23, 25, 53, 69, 111, 135, 139, 389, 445, 465, 587, 636, 873, 993, 995, 1433, 1521, 2049, 3306, 3389, 5432, 5900, 6379, 9200, 9300, 11211, 27017])
      if (!Number.isInteger(port) || port < 1024 || servicePorts.has(port)) return null
    }
    if (!url.hostname.includes('.') && !url.hostname.includes(':')) return null
    if (isPrivateHost(url.hostname)) return null
    return trimmed
  }
  // Site-relative paths are first-party links (holding art, internal
  // pages); a protocol-relative //host is not.
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !/%5c/i.test(trimmed)) return trimmed
  return null
}

/** https-only external website (write doors): bare domains gain https://. */
export function safeWebsiteUrl(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('//') || trimmed.startsWith('\\')) return null
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  if (!/^https:\/\//i.test(candidate)) return null
  const clean = safeHttpUrl(candidate)
  if (!clean) return null
  try {
    const url = new URL(clean)
    return url.toString()
  } catch { return null }
}

const SOCIAL_HOSTS: Record<string, string[]> = {
  'instagram.com': ['instagram.com', 'www.instagram.com', 'm.instagram.com'],
  // l.facebook.com is the outbound redirector (l.php?u=<anywhere>):
  // never a profile host, however it is spelled.
  'facebook.com': ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'fb.com', 'www.fb.com', 'm.fb.com'],
  'threads.net': ['threads.net', 'www.threads.net', 'threads.com', 'www.threads.com'],
  'threads.com': ['threads.com', 'www.threads.com', 'threads.net', 'www.threads.net'],
  'tiktok.com': ['tiktok.com', 'www.tiktok.com', 'm.tiktok.com'],
  'x.com': ['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'],
  'twitter.com': ['twitter.com', 'www.twitter.com', 'mobile.twitter.com', 'x.com', 'www.x.com', 'mobile.x.com'],
  'youtube.com': ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'],
  'linkedin.com': ['linkedin.com', 'www.linkedin.com'],
}

/** Path first-segments that are site plumbing, never a profile. */
const SOCIAL_RESERVED_PATHS = new Set([
  'login', 'signup', 'sign-up', 'signin', 'sign-in', 'share', 'sharer', 'watch', 'results',
  'search', 'explore', 'home', 'settings', 'privacy', 'terms', 'help', 'about', 'accounts',
  'oauth', 'dialog', 'plugins', 'tr', 'redirect', 'out', 'intent',
])

const SOCIAL_RESERVED_BY_HOST: Record<string, Set<string>> = {
  'facebook.com': new Set(['events', 'groups', 'watch', 'marketplace', 'gaming', 'pages', 'people', 'photo', 'photos', 'video', 'videos', 'reel', 'reels', 'stories', 'story', 'posts', 'l.php', 'sharer.php', 'profile.php', 'help', 'login', 'reg', 'recover', 'checkpoint', 'settings', 'notifications', 'messages', 'friends', 'memories', 'saved', 'ads', 'business', 'developers']),
  'instagram.com': new Set(['p', 'reel', 'reels', 'stories', 'story', 'tv', 'explore', 'accounts', 'direct', 'about', 'legal', 'developer', 'press', 'api', 'oauth', 'challenge', 'session', 'emails']),
  'threads.net': new Set(['t', 'post', 'search', 'activity', 'insights', 'login', 'signup', 'about', 'privacy', 'terms']),
  'threads.com': new Set(['t', 'post', 'search', 'activity', 'insights', 'login', 'signup', 'about', 'privacy', 'terms']),
  'tiktok.com': new Set(['video', 'tag', 'music', 'live', 'discover', 'following', 'foryou', 'upload', 'login', 'signup', 'about', 'legal', 'business', 'creators', 'effects', 'sticker', 'share']),
  'x.com': new Set(['i', 'home', 'explore', 'search', 'notifications', 'messages', 'settings', 'login', 'signup', 'logout', 'compose', 'hashtag', 'intent', 'share', 'tos', 'privacy', 'about', 'help', 'account', 'following', 'followers', 'lists', 'topics', 'moments', 'status']),
  'twitter.com': new Set(['i', 'home', 'explore', 'search', 'notifications', 'messages', 'settings', 'login', 'signup', 'logout', 'compose', 'hashtag', 'intent', 'share', 'tos', 'privacy', 'about', 'help', 'account', 'following', 'followers', 'lists', 'topics', 'moments', 'status']),
  'youtube.com': new Set(['watch', 'shorts', 'live', 'playlist', 'results', 'feed', 'premium', 'music', 'gaming', 'news', 'sports', 'account', 'upload', 'studio', 'about', 't', 'embed', 'clip', 'hashtag']),
  'linkedin.com': new Set(['jobs', 'feed', 'pulse', 'posts', 'events', 'groups', 'learning', 'sales', 'talent', 'ads', 'help', 'login', 'signup', 'authwall', 'uas', 'mynetwork', 'messaging', 'notifications', 'search', 'company-admin']),
}

/**
 * Reserved second segments (RED #788 M6): a profile-shaped first
 * segment followed by site plumbing (…/handle/login, …/handle/share)
 * is a redirect/share shape, not the profile.
 */
const SOCIAL_RESERVED_SECOND = new Set([
  'login', 'signup', 'sign-up', 'signin', 'share', 'sharer', 'redirect', 'out', 'away', 'exit',
  'status', 'post', 'posts', 'reel', 'reels', 'stories', 'story', 'video', 'videos', 'photo', 'photos',
  'followers', 'following', 'settings', 'about', 'tagged', 'channel', 'live', 'watch',
])

const HANDLE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const MAX_HANDLE = 64
const MAX_URL = 512

function handleSane(handle: string): boolean {
  return handle.length >= 1 && handle.length <= MAX_HANDLE && HANDLE.test(handle)
    && !handle.endsWith('.') && !handle.includes('..')
}

/**
 * Profile-shaped only: a social link that leaves is this venue's
 * profile on that network, never a post, event, group, redirector
 * or site path wearing the network's host. Query strings are
 * stripped from what leaves (tracking/redirect parameters never
 * ride a profile link; facebook profile.php?id= is the one
 * exception, kept as exactly that pair). youtu.be is a video
 * shortlink host, never a channel profile (RED #788 M6).
 */
function socialPathSane(host: string, url: URL): boolean {
  let segments: string[]
  try { segments = url.pathname.split('/').filter(Boolean).map((seg) => decodeURIComponent(seg)) } catch { return false }
  if (!segments.length) return false
  if (segments.some((seg) => seg === '.' || seg === '..' || /[\s\u0000-\u001f\u007f\\]/.test(seg))) return false
  if (segments.length > 1 && SOCIAL_RESERVED_SECOND.has(segments[1].toLowerCase())) return false
  const first = segments[0].toLowerCase()
  if (SOCIAL_RESERVED_PATHS.has(first)) return false
  if (SOCIAL_RESERVED_BY_HOST[host]?.has(first) && !(host === 'facebook.com' && (first === 'profile.php' || first === 'people' || first === 'pages'))) return false
  if (/^(l\.php|redirect|out|away|exit)$/.test(first)) return false
  if (host === 'linkedin.com') {
    return ['in', 'company', 'school', 'showcase'].includes(first)
      && segments.length === 2 && handleSane(segments[1])
  }
  if (host === 'youtube.com') {
    if (url.hostname.toLowerCase() === 'youtu.be') return false
    if (first.startsWith('@')) return segments.length === 1 && handleSane(segments[0].slice(1))
    return ['channel', 'c', 'user'].includes(first) && segments.length === 2 && handleSane(segments[1])
  }
  if (host === 'facebook.com') {
    if (first === 'profile.php') return segments.length === 1 && /^\d+$/.test(url.searchParams.get('id') ?? '')
    if (first === 'people' || first === 'pages') return segments.length === 3 && handleSane(segments[1]) && /^\d+$/.test(segments[2])
    return segments.length === 1 && handleSane(segments[0])
  }
  if (host === 'tiktok.com') {
    return segments.length === 1 && segments[0].startsWith('@') && handleSane(segments[0].slice(1))
  }
  if (host === 'threads.net' || host === 'threads.com') {
    return segments.length === 1 && segments[0].startsWith('@') && handleSane(segments[0].slice(1))
  }
  // instagram / x: one handle segment, nothing deeper — /p/<id>
  // and /<handle>/status/<id> are posts. A leading @ is not an
  // Instagram/X URL shape.
  return segments.length === 1 && !segments[0].startsWith('@') && handleSane(segments[0])
}

export function safeSocialUrl(value: string | null | undefined, host: string): string | null {
  if (!value) return null
  const rawTrimmed = value.trim()
  if (!rawTrimmed || rawTrimmed.length > MAX_URL) return null
  // Bare-domain form (instagram.com/enmore) reads as https.
  const trimmed = /^[a-z0-9-]+\.[a-z]{2,}\//i.test(rawTrimmed) ? `https://${rawTrimmed}` : rawTrimmed
  if (/^https?:\/\//i.test(trimmed)) {
    if (!/^https:\/\//i.test(trimmed)) return null
    const clean = safeHttpUrl(trimmed)
    if (!clean) return null
    let url: URL
    try { url = new URL(clean) } catch { return null }
    if (url.username || url.password || url.port) return null
    const wanted = host.toLowerCase()
    const hostname = url.hostname.toLowerCase()
    const allowed = SOCIAL_HOSTS[wanted] ?? [wanted]
    const hostOk = allowed.includes(hostname)
      || (wanted === 'linkedin.com' && /^[a-z]{2,3}\.linkedin\.com$/.test(hostname))
    if (!hostOk) return null
    if (!socialPathSane(wanted, url)) return null
    // What leaves carries no query/fragment except the facebook
    // profile.php id pair (M6 query strip).
    if (wanted === 'facebook.com' && url.pathname.replace(/\//g, '') === 'profile.php') {
      return `${url.origin}/profile.php?id=${url.searchParams.get('id')}`
    }
    return `${url.origin}${url.pathname}`
  }
  // Bare handle: @name or name, normalised to the network's
  // profile shape (@-prefixed where the network's URLs are).
  const handle = trimmed.replace(/^@/, '')
  if (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(handle) || handle.length > MAX_HANDLE) return null
  const wanted = host.toLowerCase()
  if (SOCIAL_RESERVED_PATHS.has(handle.toLowerCase())) return null
  if (SOCIAL_RESERVED_BY_HOST[wanted]?.has(handle.toLowerCase())) return null
  if (wanted === 'youtube.com' || wanted === 'tiktok.com' || wanted === 'threads.net' || wanted === 'threads.com') {
    return `https://${host}/@${handle}`
  }
  if (wanted === 'linkedin.com') return null // a bare handle cannot say in/ vs company/
  return `https://${host}/${handle}`
}
