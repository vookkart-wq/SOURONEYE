// ─────────────────────────────────────────────────────────────────────────────
// LinkedIn Public Profile Posts Extractor
// Extracts top 10 posts, reactions, comments, media, and timestamps from
// the public profile HTML retrieved via residential proxy.
// ─────────────────────────────────────────────────────────────────────────────

export interface ExtractedLinkedInPost {
  url: string;
  action?: string;
  authorName?: string;
  authorUrl?: string;
  authorHeadline?: string;
  authorAvatar?: string | null;
  text: string;
  reactions: string;
  comments: string;
  mediaImage?: string | null;
  mediaImages?: string[];
  isVideo?: boolean;
  timeAgo?: string;
  fetchedAt: string;
}

const ACTIVITY_RE = /activity-(\d{15,20})/;
const URN_RE = /urn:li:(?:activity|share):(\d{15,20})/;

/**
 * Extracts 64-bit activity/share ID from LinkedIn post URL
 */
export function extractActivityId(url: string): string | null {
  if (!url) return null;
  const m = ACTIVITY_RE.exec(url) || URN_RE.exec(url);
  return m ? m[1] : null;
}

/**
 * LinkedIn Activity IDs are Twitter Snowflake-style IDs where
 * (id >> 22) yields the exact UTC creation timestamp in milliseconds.
 */
export function activityIdToTimestampMs(activityId: string): number | null {
  try {
    const ts = Number(BigInt(activityId) >> 22n);
    if (ts < 1050000000000 || ts > Date.now() + 86400000 || !Number.isFinite(ts)) return null;
    return ts;
  } catch {
    return null;
  }
}

/**
 * Parses fuzzy relative timeAgo strings (e.g. "1d", "3w", "2mo", "1y", localized variations)
 * into approximate UTC timestamp in milliseconds.
 */
export function parseRelativeTimeAgoToMs(timeAgo?: string, baseMs?: number): number | null {
  if (!timeAgo) return null;
  const s = timeAgo.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const now = baseMs || Date.now();

  // If it's a 4-digit number (e.g. 1983, 2003, 2020), it is almost always scraped metadata, not a genuine relative timeAgo.
  if (/^\d{4}$/.test(s)) return null;

  const m = /^(\d+)\s*([a-zàâäéèêëîïôöùûüçñµ]+)$/.exec(s);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  const unit = m[2];

  const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
  const WEEK = 7 * DAY, MONTH = 30.44 * DAY, YEAR = 365.25 * DAY;

  if (/^(s|sec|secs|second|seconds|seg|giay)$/.test(unit)) return now - n * 1000;
  if (/^(m|min|mins|minute|minutes|minuto|minuti|phut)$/.test(unit)) return now - n * MIN;
  if (/^(h|hr|hrs|hour|hours|heure|heures|hora|horas|ore|gio|saat)$/.test(unit)) return now - n * HOUR;
  if (/^(d|day|days|jour|jours|dia|dias|giorno|giorni|tag|tagen|ngay|g|j|n)$/.test(unit)) return now - n * DAY;
  if (/^(w|week|weeks|sem|semaine|semana|sett|settimana|woche|tuan|tuoi|ned)$/.test(unit)) return now - n * WEEK;
  if (/^(mo|mos|month|months|monat|monate|mois|mese|mesi|mes|meses|thang)$/.test(unit)) return now - n * MONTH;
  if (/^(y|yr|yrs|year|years|an|ans|anno|anni|ano|anos|jahr|jahre|nam|rok|a)$/.test(unit)) return now - n * YEAR;

  return null;
}

/**
 * Converts a URL slug (e.g. 'maurinefanguy' or 'emily-zimnoski') to formatted name
 */
export function formatSlugToName(slug?: string): string {
  if (!slug) return '';
  return slug
    .replace(/-[0-9a-f]{5,}$/i, '')
    .split(/[-_]+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

/**
 * Checks whether the post action represents a liked / reacted post
 */
export function isLikedPost(action?: string): boolean {
  if (!action) return false;
  return /(?:like|liked|aimé|piace|gusta|gostou|thích|reagiu|consigliato|reacted)/i.test(action);
}

/**
 * Checks whether the post action represents an authored post vs liked/reposted
 */
export function isAuthoredPost(action?: string): boolean {
  if (!action) return true;
  const a = action.toLowerCase();
  return !/(?:repost|shared|compartilhou|diffuso|like|liked|aimé|piace|gusta|gostou|thích|reagiu|consigliato|reacted)/i.test(a);
}

/**
 * Resolves candidate's action timestamp vs post snowflake timestamp
 */
export function resolveCandidateActivityTimestamp(post: ExtractedLinkedInPost): { actedMs: number; snowflakeMs: number } {
  const baseMs = post.fetchedAt ? new Date(post.fetchedAt).getTime() : Date.now();
  const id = extractActivityId(post.url);
  const snowflakeMs = id ? activityIdToTimestampMs(id) : null;
  const authored = isAuthoredPost(post.action);

  if (authored && snowflakeMs) {
    return { actedMs: snowflakeMs, snowflakeMs };
  }

  const fuzzyMs = parseRelativeTimeAgoToMs(post.timeAgo, baseMs);
  if (fuzzyMs) {
    return { actedMs: fuzzyMs, snowflakeMs: snowflakeMs || fuzzyMs };
  }

  if (snowflakeMs) {
    return { actedMs: snowflakeMs, snowflakeMs };
  }

  return { actedMs: 0, snowflakeMs: 0 };
}

/**
 * Extracts public posts and author profile images from JSON-LD schema
 * (DiscussionForumPosting, SocialMediaPosting, etc.)
 */
export function extractPostsFromJsonLd(rawHtml: string, nowIso = new Date().toISOString()): ExtractedLinkedInPost[] {
  const posts: ExtractedLinkedInPost[] = [];
  const scriptRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;

  while ((match = scriptRegex.exec(rawHtml)) !== null) {
    try {
      const data = JSON.parse(match[1]);
      const items = Array.isArray(data)
        ? data
        : Array.isArray(data['@graph'])
        ? data['@graph']
        : [data];

      let personAvatar: string | null = null;
      for (const it of items) {
        if (it && it['@type'] === 'Person' && it.image) {
          const imgUrl = typeof it.image === 'string' ? it.image : it.image.contentUrl || it.image.url;
          if (imgUrl && !imgUrl.includes('ghost')) {
            personAvatar = imgUrl;
          }
        }
      }

      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const type = item['@type'];
        if (
          type === 'DiscussionForumPosting' ||
          type === 'SocialMediaPosting' ||
          type === 'BlogPosting'
        ) {
          const postUrl = item.url || item.mainEntityOfPage || item['@id'];
          if (!postUrl || typeof postUrl !== 'string' || !postUrl.includes('linkedin.com/posts/')) continue;
          const cleanUrl = postUrl.split('?')[0];
          if (posts.some(p => p.url === cleanUrl)) continue;

          let authorName = item.author?.name;
          let authorUrl = item.author?.url;
          let authorAvatar = personAvatar;

          const text = (item.text || item.articleBody || item.headline || '').trim();

          let reactions = '0';
          if (item.interactionStatistic) {
            const stats = Array.isArray(item.interactionStatistic) ? item.interactionStatistic : [item.interactionStatistic];
            for (const stat of stats) {
              if (stat && (stat.interactionType?.includes('LikeAction') || stat.interactionType?.includes('CommentAction'))) {
                reactions = String(stat.userInteractionCount || '0');
              }
            }
          }

          let timeAgo = '';
          if (item.datePublished) {
            const pubMs = new Date(item.datePublished).getTime();
            const diffMs = Date.now() - pubMs;
            const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
            if (diffDays < 1) timeAgo = 'today';
            else if (diffDays < 7) timeAgo = `${diffDays}d`;
            else if (diffDays < 30) timeAgo = `${Math.floor(diffDays / 7)}w`;
            else if (diffDays < 365) timeAgo = `${Math.floor(diffDays / 30)}mo`;
            else timeAgo = `${Math.floor(diffDays / 365)}y`;
          }

          posts.push({
            url: cleanUrl,
            action: authorName ? `${authorName} posted this` : undefined,
            authorName,
            authorUrl,
            authorAvatar,
            text: text || '(Shared link / media)',
            reactions,
            comments: '0',
            timeAgo,
            fetchedAt: nowIso
          });
        }
      }
    } catch {
      // Ignore JSON parse errors
    }
  }

  return posts;
}

export function extractLinkedInPostsFromHtml(rawHtml: string): ExtractedLinkedInPost[] {
  const posts: ExtractedLinkedInPost[] = [];
  const nowIso = new Date().toISOString();

  // 1. Primary: LinkedIn public profiles render activity cards inside <li> items marked with slide-list__item
  const parts = rawHtml.split(/<li[^>]*slide-list__item/gi);

  for (let i = 1; i < parts.length; i++) {
    const cardHtml = parts[i];

    // 1. Post URL (href to /posts/...)
    const urlMatch =
      cardHtml.match(/href="(https:\/\/[^"]*linkedin\.com\/posts\/[^"?\s]+)/i) ||
      cardHtml.match(/data-share-url="(https:\/\/[^"]*linkedin\.com\/posts\/[^"?\s]+)/i);
    if (!urlMatch) continue;
    const postUrl = urlMatch[1].split('?')[0];
    if (posts.some((p) => p.url === postUrl)) continue; // Deduplicate

    // 2. Action / Context (e.g. "Benjamin Twombly reposted this", "Satya Nadella shared this", "Simon Kalouche liked this")
    let actionText = '';
    const facePileMatch = cardHtml.match(/class="[^"]*face-pile[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
    if (facePileMatch) {
      const text = facePileMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (text && /(?:repost|shared|compartilhou|diffuso|like|liked|aimé|piace|gusta|gostou|thích|reagiu|consigliato|reacted)/i.test(text)) {
        actionText = text;
      }
    }

    if (!actionText) {
      const srOnlyMatches = cardHtml.matchAll(/<span class="sr-only">\s*([\s\S]*?)\s*<\/span>/gi);
      for (const m of srOnlyMatches) {
        const candidate = m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (/(?:repost|shared|compartilhou|diffuso|like|liked|aimé|piace|gusta|gostou|thích|reagiu|consigliato|reacted)/i.test(candidate)) {
          actionText = candidate;
          break;
        }
      }
    }

    // 3. Author Card Extraction (publisher-author-card)
    const authorCardMatch = cardHtml.match(/class="[^"]*publisher-author-card[^"]*"[\s\S]*?<\/div>\s*<\/div>/i);
    const authorBlock = authorCardMatch ? authorCardMatch[0] : cardHtml;

    // Author profile / company URL
    const authorUrlMatch =
      authorBlock.match(/href="([^"]*linkedin\.com\/(?:in|company|school)\/[^"?\s]+)"/i) ||
      cardHtml.match(/href="([^"]*linkedin\.com\/(?:in|company|school)\/[^"?\s]+)"/i);
    const authorUrl = authorUrlMatch ? authorUrlMatch[1].replace(/&amp;/g, '&') : undefined;

    // Author Name
    const titleMatch = authorBlock.match(/<h3[^>]*class="[^"]*base-main-card__title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i);
    const srOnlyMatch = authorBlock.match(/data-tracking-control-name="publisher-author-card"[^>]*>[\s\S]*?<span class="sr-only">\s*([\s\S]*?)\s*<\/span>/i);
    const ariaMatch = authorBlock.match(/<div[^>]*role="img"[^>]*aria-label="([^"]+)"/i);
    const urlSlugMatch = postUrl.match(/linkedin\.com\/posts\/([a-zA-Z0-9\-_]+?)_/i);

    let rawName =
      (titleMatch ? titleMatch[1].replace(/<[^>]+>/g, '').trim() : '') ||
      (srOnlyMatch ? srOnlyMatch[1].replace(/<[^>]+>/g, '').trim() : '') ||
      (ariaMatch ? ariaMatch[1].trim() : '');

    let authorName = rawName ? rawName.replace(/\s+/g, ' ').trim() : '';
    if (!authorName && urlSlugMatch && urlSlugMatch[1]) {
      authorName = formatSlugToName(urlSlugMatch[1]);
    }

    // Author Avatar (ignoring ghost/placeholder images)
    let authorAvatar: string | null = null;
    const avatarMatch =
      authorBlock.match(/data-delayed-url="([^"]*(?:displayphoto|company-logo|scale_)[^"]*)"/i) ||
      cardHtml.match(/data-delayed-url="([^"]*(?:displayphoto|company-logo|scale_)[^"]*)"/i);
    if (avatarMatch) {
      const rawAvatar = avatarMatch[1].replace(/&amp;/g, '&');
      if (!rawAvatar.includes('ghost') && !rawAvatar.includes('aero-v1/sc/h/')) {
        authorAvatar = rawAvatar;
      }
    }

    // 4. Post Text Content — preserve paragraph breaks & newlines
    let text = '';
    const seeMoreMatch = cardHtml.match(/class="[^"]*see-more-text[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const pMatch = cardHtml.match(/<p[^>]*class="[^"]*attributed-text[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    const rawSnippet = seeMoreMatch ? seeMoreMatch[1] : (pMatch ? pMatch[1] : '');

    if (rawSnippet) {
      text = rawSnippet
        .replace(/<button[^>]*>[\s\S]*?<\/button>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/li>/gi, '\n')
        .replace(/<\/(?:p|div|section|article)>/gi, '\n\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/[ \t]+/g, ' ')
        .replace(/\r/g, '')
        .replace(/\n\s*\n\s*\n+/g, '\n\n')
        .trim();
    }

    // 5. Reactions count
    let reactionCount = '0';
    const reactionMatch =
      cardHtml.match(/data-test-id="social-actions__reaction-count"[^>]*>\s*([\d,kKmM\.]+)\s*</i) ||
      cardHtml.match(/data-num-reactions="(\d+)"/i);
    if (reactionMatch) {
      reactionCount = reactionMatch[1].trim();
    }

    // 6. Comments count
    let commentCount = '0';
    const commentMatch =
      cardHtml.match(/data-num-comments="(\d+)"/i) ||
      cardHtml.match(/data-test-id="social-actions__comments"[^>]*>\s*([\d,kKmM]+)\s*Comment/i);
    if (commentMatch) {
      commentCount = commentMatch[1].trim();
    }

    // 7. Media / Image & Video extraction
    const mediaImages: string[] = [];
    const mediaRegex = /(?:data-delayed-url|data-src|src)="([^"]+)"/gi;
    let imgMatch: RegExpExecArray | null;
    while ((imgMatch = mediaRegex.exec(cardHtml)) !== null) {
      const rawUrl = imgMatch[1].replace(/&amp;/g, '&');
      const isMediaCandidate =
        (rawUrl.includes('feedshare') ||
          rawUrl.includes('articleshare') ||
          rawUrl.includes('image-shrink') ||
          rawUrl.includes('videocover') ||
          rawUrl.includes('dms/image') ||
          rawUrl.includes('media.licdn.com')) &&
        !rawUrl.includes('displayphoto') &&
        !rawUrl.includes('company-logo') &&
        !rawUrl.includes('aero-v1') &&
        !rawUrl.includes('/sc/h/') &&
        !rawUrl.startsWith('data:image');

      if (isMediaCandidate && !mediaImages.includes(rawUrl)) {
        mediaImages.push(rawUrl);
      }
    }

    const isVideo =
      /videocover/i.test(cardHtml) ||
      /<video/i.test(cardHtml) ||
      /class="[^"]*video-js/i.test(cardHtml) ||
      /data-entity-type="video"/i.test(cardHtml);

    const mediaImage = mediaImages.length > 0 ? mediaImages[0] : null;

    // 8. Time / Date (e.g. "1d", "3w", "2mo")
    let timeAgo = '';
    const timeMatch =
      cardHtml.match(/<time[^>]*>([\s\S]*?)<\/time>/i) ||
      cardHtml.match(/class="[^"]*base-main-card__metadata[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    if (timeMatch) {
      timeAgo = timeMatch[1].replace(/<[^>]+>/g, '').trim();
    }

    posts.push({
      url: postUrl,
      action: actionText,
      authorName: authorName || undefined,
      authorUrl: authorUrl || undefined,
      authorAvatar,
      text: text || '(Shared link / media)',
      reactions: reactionCount,
      comments: commentCount,
      mediaImage,
      mediaImages,
      isVideo,
      timeAgo,
      fetchedAt: nowIso
    });
  }

  // 2. Fallback: If 0 carousel items found, extract JSON-LD structured data (DiscussionForumPosting)
  if (posts.length === 0) {
    const jsonLdPosts = extractPostsFromJsonLd(rawHtml, nowIso);
    if (jsonLdPosts.length > 0) {
      posts.push(...jsonLdPosts);
    }
  }

  // 3. Fallback: Standalone post cards in DOM outside slide-list__item
  if (posts.length === 0) {
    const postUrlMatches = [...rawHtml.matchAll(/href="(https:\/\/[^"]*linkedin\.com\/posts\/[^"?\s]+)/gi)];
    for (const m of postUrlMatches) {
      const postUrl = m[1].split('?')[0];
      if (posts.some(p => p.url === postUrl)) continue;
      posts.push({
        url: postUrl,
        text: '(Public Post)',
        reactions: '0',
        comments: '0',
        fetchedAt: nowIso
      });
    }
  }

  // Option 1 Tiered Sorting:
  // Tier 1: Authored & Reposted posts (Candidate's active voice and shares)
  // Tier 2: Liked & Reacted posts (Passive engagement)
  // Within each tier: reverse-chronological by candidate's action date, tie-broken by Snowflake ID
  const postsWithTimestamps = posts.map((p, idx) => {
    const isLiked = isLikedPost(p.action);
    const tier = isLiked ? 2 : 1;
    return {
      post: p,
      tier,
      domIdx: idx,
      ...resolveCandidateActivityTimestamp(p)
    };
  });

  postsWithTimestamps.sort((a, b) =>
    (a.tier - b.tier) ||
    (b.actedMs - a.actedMs) ||
    (b.snowflakeMs - a.snowflakeMs) ||
    (a.domIdx - b.domIdx)
  );

  return postsWithTimestamps.slice(0, 10).map((item) => item.post);
}
