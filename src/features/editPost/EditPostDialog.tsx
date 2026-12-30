import {useCallback, useRef, useState} from 'react'
import {View} from 'react-native'
import {
  type AppBskyFeedDefs,
  type AppBskyFeedPost,
  type RichText,
  RichText as RichTextAPI,
} from '@atproto/api'
import {msg} from '@lingui/macro'
import {useLingui} from '@lingui/react'

import {MAX_GRAPHEME_LENGTH} from '#/lib/constants'
import {cleanError} from '#/lib/strings/errors'
import {logger} from '#/logger'
import {type Shadow} from '#/state/cache/post-shadow'
import {useProfileQuery} from '#/state/queries/profile'
import {useSession} from '#/state/session'
import {CharProgress} from '#/view/com/composer/char-progress/CharProgress'
import {TextInput} from '#/view/com/composer/text-input/TextInput'
import {type TextInputRef} from '#/view/com/composer/text-input/TextInput.types'
import * as Toast from '#/view/com/util/Toast'
import {UserAvatar} from '#/view/com/util/UserAvatar'
import {atoms as a, useTheme, web} from '#/alf'
import {Admonition} from '#/components/Admonition'
import {Button, ButtonText} from '#/components/Button'
import * as Dialog from '#/components/Dialog'
import {Loader} from '#/components/Loader'
import {Text} from '#/components/Typography'
import {IS_NATIVE} from '#/env'
import {PostChangedError, useEditPostMutation} from './useEditPostMutation'
import {getEditableText} from './util'

/**
 * Text-only post editor. Editing is always available for your own posts:
 * there is no time window and no account-age restriction.
 */
export function EditPostDialog({
  control,
  post,
  record,
}: {
  control: Dialog.DialogControlProps
  post: Shadow<AppBskyFeedDefs.PostView>
  record: AppBskyFeedPost.Record
}) {
  return (
    <Dialog.Outer control={control} nativeOptions={{preventExpansion: true}}>
      <Dialog.Handle />
      <EditPostDialogInner control={control} post={post} record={record} />
    </Dialog.Outer>
  )
}

function EditPostDialogInner({
  control,
  post,
  record,
}: {
  control: Dialog.DialogControlProps
  post: Shadow<AppBskyFeedDefs.PostView>
  record: AppBskyFeedPost.Record
}) {
  const {_} = useLingui()
  const t = useTheme()
  const {currentAccount} = useSession()
  const {data: profile} = useProfileQuery({did: currentAccount?.did})
  const {mutateAsync: editPost, isPending} = useEditPostMutation()
  const [richtext, setRichtext] = useState<RichText>(
    () => new RichTextAPI({text: getEditableText(record)}),
  )
  const [error, setError] = useState('')
  const textInputRef = useRef<TextInputRef>(null)

  const overLimit = richtext.graphemeLength > MAX_GRAPHEME_LENGTH
  const canSave = !isPending && richtext.text.trim().length > 0 && !overLimit

  const onSave = useCallback(async () => {
    if (!canSave) return
    try {
      const {confirmed} = await editPost({post, richtext})
      control.close()
      setTimeout(() => {
        Toast.show(
          confirmed
            ? _(msg`Your post was updated`)
            : _(msg`Your post was updated, waiting for it to sync`),
        )
      }, 500)
    } catch (e) {
      if (e instanceof PostChangedError) {
        setError(_(msg`This post was modified elsewhere. Close and try again.`))
      } else {
        logger.error('Failed to edit post', {message: e})
        setError(cleanError(e instanceof Error ? e.message : String(e)))
      }
    }
  }, [canSave, editPost, post, richtext, control, _])

  return (
    <Dialog.Inner
      label={_(msg`Edit post`)}
      style={[web({maxWidth: 500}), t.atoms.bg]}>
      <View
        style={[
          a.flex_row,
          a.align_center,
          a.justify_between,
          a.px_lg,
          a.pt_lg,
        ]}>
        <Text style={[a.text_2xl, a.font_bold]}>{_(msg`Edit post`)}</Text>
        <CharProgress count={richtext.graphemeLength} />
      </View>

      <View style={a.px_lg}>
        {overLimit && (
          <Admonition type="error" style={a.my_sm}>
            {_(msg`This post is too long.`)}
          </Admonition>
        )}
        {error && (
          <Admonition type="error" style={a.my_sm}>
            {error}
          </Admonition>
        )}
      </View>

      <View style={[a.flex_row, a.gap_sm, a.px_lg, a.pt_sm]}>
        <UserAvatar
          avatar={profile?.avatar}
          size={42}
          type={profile?.associated?.labeler ? 'labeler' : 'user'}
          style={[a.mt_xs]}
        />
        <View
          style={[
            a.flex_1,
            a.rounded_md,
            a.border,
            t.atoms.bg_contrast_100,
            t.atoms.border_contrast_low,
            web({cursor: 'text'}),
          ]}>
          <TextInput
            ref={textInputRef}
            richtext={richtext}
            style={[a.flex_1, a.px_sm, a.py_sm, web({cursor: 'text'})]}
            placeholder={_(msg`Edit your post`)}
            autoFocus={IS_NATIVE}
            webForceMinHeight
            hasRightPadding={false}
            isActive
            setRichText={setRichtext}
            onPhotoPasted={() => {
              // Media edits aren't supported, ignore pasted photos
            }}
            onPressPublish={onSave}
            onNewLink={() => {
              // Media edits aren't supported, ignore new links
            }}
            onError={setError}
            onFocus={() => {}}
            accessible={true}
            accessibilityLabel={_(msg`Edit post`)}
            accessibilityHint={_(msg`Edits the text of your post`)}
          />
        </View>
      </View>

      <View style={[a.flex_row, a.gap_md, a.px_lg, a.pt_lg, a.pb_lg]}>
        <Button
          label={_(msg`Cancel`)}
          variant="ghost"
          color="secondary"
          size="small"
          onPress={() => control.close()}>
          <ButtonText>{_(msg`Cancel`)}</ButtonText>
        </Button>
        <View style={a.flex_1} />
        <Button
          testID="editPostSaveBtn"
          label={_(msg`Save`)}
          color="primary"
          size="small"
          onPress={onSave}
          disabled={!canSave}>
          <ButtonText>{isPending ? <Loader /> : _(msg`Save`)}</ButtonText>
        </Button>
      </View>
    </Dialog.Inner>
  )
}
