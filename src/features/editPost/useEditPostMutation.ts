import {
  AppBskyFeedPost,
  type AppBskyFeedPost as AppBskyFeedPostNS,
  AtUri,
  type RichText,
} from '@atproto/api'
import {useMutation, useQueryClient} from '@tanstack/react-query'

import {resolveRT} from '#/lib/api/index'
import {updatePostShadow} from '#/state/cache/post-shadow'
import {useAgent} from '#/state/session'

export class PostChangedError extends Error {
  constructor() {
    super('Post changed since the edit started')
  }
}

export type EditPostResult = {
  cid: string
  record: AppBskyFeedPostNS.Record
}

export function useEditPostMutation() {
  const agent = useAgent()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      post,
      richtext,
    }: {
      post: {uri: string; cid: string}
      richtext: RichText
    }): Promise<EditPostResult> => {
      const atUri = new AtUri(post.uri)
      const repo = atUri.host
      const collection = 'app.bsky.feed.post'
      const rkey = atUri.rkey

      /*
       * Edit the record as the PDS has it rather than the AppView's copy, so
       * an edit can't overwrite a change made elsewhere.
       */
      const current = await agent.com.atproto.repo.getRecord({
        repo,
        collection,
        rkey,
      })
      if (!AppBskyFeedPost.isRecord(current.data.value)) {
        throw new PostChangedError()
      }
      const record = current.data.value as AppBskyFeedPostNS.Record

      const rt = await resolveRT(agent, richtext)
      const next: AppBskyFeedPostNS.Record = {
        ...record,
        text: rt.text,
        facets: rt.facets?.length ? rt.facets : undefined,
      }
      if (!next.facets) {
        delete next.facets
      }

      /*
       * Use an optimistic concurrency check when we know the current CID,
       * otherwise fall back to a plain write so a previously unconfirmed edit
       * doesn't block future edits.
       */
      const swapRecord = current.data.cid === post.cid ? post.cid : undefined
      const res = await agent.com.atproto.repo.putRecord({
        repo,
        collection,
        rkey,
        record: next,
        swapRecord,
      })
      const cid = res.data.cid

      updatePostShadow(queryClient, post.uri, {edit: {cid, record: next}})
      return {cid, record: next}
    },
  })
}
