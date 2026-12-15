import {type AppBskyEmbedDefs, type AppBskyEmbedImages} from '@atproto/api'

/**
 * Minimal hand-rolled definitions for `app.bsky.embed.gallery`, introduced
 * upstream in bluesky-social/atproto@41a561e ([APP-1983] New gallery embed
 * type). The generated types are not yet available in @atproto/api 0.18.x,
 * so we define them here; swap this out for the generated namespace when the
 * SDK is upgraded.
 */

export interface AppBskyEmbedGalleryViewImage {
  $type?: 'app.bsky.embed.gallery#viewImage'
  /** Fully-qualified URL where a thumbnail of the image can be fetched. */
  thumbnail: string
  /** Fully-qualified URL where a large version of the image can be fetched. */
  fullsize: string
  /** Alt text description of the image, for accessibility. */
  alt: string
  aspectRatio?: AppBskyEmbedDefs.AspectRatio
}

export interface AppBskyEmbedGalleryView {
  $type?: 'app.bsky.embed.gallery#view'
  items: AppBskyEmbedGalleryViewImage[]
}

/**
 * Lenient on purpose: app views are expected to emit `#viewImage` items, but
 * some backends still emit record-shaped `#image` items into the view, so we
 * accept either `$type` (or none) as long as the view fields exist.
 */
function isViewImage(v: unknown): v is AppBskyEmbedGalleryViewImage {
  if (typeof v !== 'object' || v === null) return false
  const o = v as Record<string, unknown>
  if (
    o.$type !== undefined &&
    o.$type !== 'app.bsky.embed.gallery#viewImage' &&
    o.$type !== 'app.bsky.embed.gallery#image'
  ) {
    return false
  }
  return (
    typeof o.thumbnail === 'string' &&
    typeof o.fullsize === 'string' &&
    typeof o.alt === 'string'
  )
}

export const AppBskyEmbedGallery = {
  isView(v: unknown): v is AppBskyEmbedGalleryView {
    return (
      typeof v === 'object' &&
      v !== null &&
      (v as Record<string, unknown>).$type === 'app.bsky.embed.gallery#view' &&
      Array.isArray((v as Record<string, unknown>).items)
    )
  },

  /**
   * Normalises gallery items into `app.bsky.embed.images` view shapes so
   * existing image rendering (grid, single, lightbox) can be reused. Items
   * that do not carry view fields are skipped rather than rejecting the
   * whole embed.
   */
  itemsToImagesView(
    items: AppBskyEmbedGalleryViewImage[],
  ): AppBskyEmbedImages.ViewImage[] {
    return items.filter(isViewImage).map(item => ({
      $type: 'app.bsky.embed.images#viewImage',
      thumb: item.thumbnail,
      fullsize: item.fullsize,
      alt: item.alt,
      aspectRatio: item.aspectRatio,
    }))
  },
}
