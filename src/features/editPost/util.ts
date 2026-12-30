import {type AppBskyFeedPost, RichText as RichTextAPI} from '@atproto/api'

import {richTextToString} from '#/lib/strings/rich-text-helpers'

/**
 * The text to prefill the edit composer with. Shortened links are expanded
 * back to their full URL, so that re-detecting facets on save produces the
 * same result as the original composer flow did.
 */
export function getEditableText(record: AppBskyFeedPost.Record): string {
  const rt = new RichTextAPI({text: record.text, facets: record.facets})
  return richTextToString(rt, false)
}
