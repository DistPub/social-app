import {useCallback, useImperativeHandle, useRef, useState} from 'react'
import {useWindowDimensions, View} from 'react-native'
import {msg, Trans} from '@lingui/macro'
import {useLingui} from '@lingui/react'

import {BSKY_SERVICE} from '#/lib/constants'
import {type PdsProbeResult} from '#/lib/pds-picker/probe'
import {type PdsProbePhase} from '#/lib/pds-picker/usePdsProbe'
import {toNiceDomain} from '#/lib/strings/url-helpers'
import * as persisted from '#/state/persisted'
import {useSession} from '#/state/session'
import {atoms as a, platform, useBreakpoints, useTheme, web} from '#/alf'
import {Admonition} from '#/components/Admonition'
import {Button, ButtonText} from '#/components/Button'
import * as Dialog from '#/components/Dialog'
import * as SegmentedControl from '#/components/forms/SegmentedControl'
import * as TextField from '#/components/forms/TextField'
import {Globe_Stroke2_Corner0_Rounded as Globe} from '#/components/icons/Globe'
import {InlineLinkText} from '#/components/Link'
import {Loader} from '#/components/Loader'
import {Text} from '#/components/Typography'
import {useAnalytics} from '#/analytics'

type SegmentedControlOptions = typeof BSKY_SERVICE | 'custom'

/**
 * Live, on-device probe results for the signup provider dropdown. Optional:
 * only StepInfo supplies it; the login screen uses the same dialog without
 * suggestions.
 */
export type PdsProbeData = {
  results: PdsProbeResult[]
  phase: PdsProbePhase
}

export function ServerInputDialog({
  control,
  onSelect,
  pdsProbe,
}: {
  control: Dialog.DialogOuterProps['control']
  onSelect: (url: string) => void
  pdsProbe?: PdsProbeData
}) {
  const ax = useAnalytics()
  const {height} = useWindowDimensions()
  const formRef = useRef<DialogInnerRef>(null)

  // persist these options between dialog open/close. Defaults to 'custom':
  // the default provider (Fatesky) is already selected before opening this
  // dialog, so opening it signals intent to change providers — land directly
  // on the custom tab (where signup suggestions live).
  const [fixedOption, setFixedOption] =
    useState<SegmentedControlOptions>('custom')
  const [previousCustomAddress, setPreviousCustomAddress] = useState('')

  const onClose = useCallback(() => {
    const result = formRef.current?.getFormState()
    if (result) {
      onSelect(result)
      if (result !== BSKY_SERVICE) {
        setPreviousCustomAddress(result)
      }
    }
    ax.metric('signin:hostingProviderPressed', {
      hostingProviderDidChange: fixedOption !== BSKY_SERVICE,
    })
  }, [ax, onSelect, fixedOption])

  return (
    <Dialog.Outer
      control={control}
      onClose={onClose}
      nativeOptions={platform({
        android: {minHeight: height / 2},
        ios: {preventExpansion: true},
      })}>
      <Dialog.Handle />
      <DialogInner
        formRef={formRef}
        fixedOption={fixedOption}
        setFixedOption={setFixedOption}
        initialCustomAddress={previousCustomAddress}
        pdsProbe={pdsProbe}
      />
    </Dialog.Outer>
  )
}

type DialogInnerRef = {getFormState: () => string | null}

function DialogInner({
  formRef,
  fixedOption,
  setFixedOption,
  initialCustomAddress,
  pdsProbe,
}: {
  formRef: React.Ref<DialogInnerRef>
  fixedOption: SegmentedControlOptions
  setFixedOption: (opt: SegmentedControlOptions) => void
  initialCustomAddress: string
  pdsProbe?: PdsProbeData
}) {
  const control = Dialog.useDialogContext()
  const {_} = useLingui()
  const t = useTheme()
  const {accounts} = useSession()
  const {gtMobile} = useBreakpoints()
  const [customAddress, setCustomAddress] = useState(initialCustomAddress)
  const [pdsAddressHistory, setPdsAddressHistory] = useState<string[]>(
    persisted.get('pdsAddressHistory') || [],
  )

  useImperativeHandle(
    formRef,
    () => ({
      getFormState: () => {
        let url
        if (fixedOption === 'custom') {
          url = customAddress.trim().toLowerCase()
          if (!url) {
            return null
          }
        } else {
          url = fixedOption
        }
        if (!url.startsWith('http://') && !url.startsWith('https://')) {
          if (url === 'localhost' || url.startsWith('localhost:')) {
            url = `http://${url}`
          } else {
            url = `https://${url}`
          }
        }

        if (fixedOption === 'custom') {
          if (!pdsAddressHistory.includes(url)) {
            const newHistory = [url, ...pdsAddressHistory.slice(0, 4)]
            setPdsAddressHistory(newHistory)
            persisted.write('pdsAddressHistory', newHistory)
          }
        }

        return url
      },
    }),
    [customAddress, fixedOption, pdsAddressHistory],
  )

  const isFirstTimeUser = accounts.length === 0

  return (
    <Dialog.ScrollableInner
      accessibilityDescribedBy="dialog-description"
      accessibilityLabelledBy="dialog-title"
      style={web({maxWidth: 500})}>
      <View style={[a.relative, a.gap_md, a.w_full]}>
        <Text nativeID="dialog-title" style={[a.text_2xl, a.font_bold]}>
          <Trans>Choose your account provider</Trans>
        </Text>
        <SegmentedControl.Root
          type="tabs"
          label={_(msg`Account provider`)}
          value={fixedOption}
          onChange={setFixedOption}>
          <SegmentedControl.Item
            testID="bskyServiceSelectBtn"
            value={BSKY_SERVICE}
            label={_(msg`Fatesky`)}>
            <SegmentedControl.ItemText>
              {_(msg`Fatesky`)}
            </SegmentedControl.ItemText>
          </SegmentedControl.Item>
          <SegmentedControl.Item
            testID="customSelectBtn"
            value="custom"
            label={_(msg`Custom`)}>
            <SegmentedControl.ItemText>
              {_(msg`Custom`)}
            </SegmentedControl.ItemText>
          </SegmentedControl.Item>
        </SegmentedControl.Root>

        {fixedOption === BSKY_SERVICE && isFirstTimeUser && (
          <View role="tabpanel">
            <Admonition type="tip">
              <Trans>
                Fatesky is an open network where you can choose your own
                provider. If you're new here, we recommend sticking with the
                default Fatesky option.
              </Trans>
            </Admonition>
          </View>
        )}

        {fixedOption === 'custom' && (
          <View role="tabpanel" style={[a.gap_sm]}>
            {pdsProbe && pdsProbe.results.length > 0 && (
              <View testID="pdsSuggestionsList" style={[a.gap_xs]}>
                <TextField.LabelText nativeID="pds-suggestions-label">
                  <Trans>Suggested providers</Trans>
                </TextField.LabelText>
                {pdsProbe.results.map(result => (
                  <Button
                    key={result.url}
                    variant="ghost"
                    color="primary"
                    label={_(msg`Use ${toNiceDomain(result.url)}`)}
                    style={[
                      a.flex_row,
                      a.align_center,
                      a.justify_between,
                      a.px_sm,
                      a.py_xs,
                      a.rounded_sm,
                    ]}
                    onPress={() => {
                      // Selecting a suggestion goes through the same form
                      // state as manual input: onClose → getFormState() will
                      // read exactly this value and call onSelect with it
                      // (idempotent, no override — PRD D6).
                      // The close is deferred one tick: on web, Dialog
                      // close() invokes onClose synchronously, which would
                      // otherwise read stale form state via
                      // useImperativeHandle before this change commits.
                      setFixedOption('custom')
                      setCustomAddress(result.url)
                      setTimeout(() => control.close(), 0)
                    }}>
                    <ButtonText>{toNiceDomain(result.url)}</ButtonText>
                    <Text
                      style={[
                        a.text_sm,
                        t.atoms.text_contrast_medium,
                        {flexShrink: 0},
                      ]}>
                      {pdsSuggestionMeta(result)}
                    </Text>
                  </Button>
                ))}
              </View>
            )}

            <TextField.LabelText nativeID="address-input-label">
              <Trans>Server address</Trans>
            </TextField.LabelText>
            <TextField.Root>
              <TextField.Icon icon={Globe} />
              <Dialog.Input
                testID="customServerTextInput"
                value={customAddress}
                onChangeText={setCustomAddress}
                label="my-server.com"
                accessibilityLabelledBy="address-input-label"
                autoCapitalize="none"
                keyboardType="url"
              />
            </TextField.Root>
            {pdsAddressHistory.length > 0 && (
              <View style={[a.flex_row, a.flex_wrap, a.mt_xs]}>
                {pdsAddressHistory.map(uri => (
                  <Button
                    key={uri}
                    variant="ghost"
                    color="primary"
                    label={uri}
                    style={[a.px_sm, a.py_xs, a.rounded_sm, a.gap_sm]}
                    onPress={() => setCustomAddress(uri)}>
                    <ButtonText>{uri}</ButtonText>
                  </Button>
                ))}
              </View>
            )}
            {pdsProbe && (
              <PdsProbeStatus
                phase={pdsProbe.phase}
                hasResults={pdsProbe.results.length > 0}
              />
            )}
          </View>
        )}

        <View style={[a.py_xs]}>
          <Text
            style={[t.atoms.text_contrast_medium, a.text_sm, a.leading_snug]}>
            {isFirstTimeUser ? (
              <Trans>
                If you're a developer, you can host your own server.
              </Trans>
            ) : (
              <Trans>
                Fatesky is an open network where you can choose your hosting
                provider. If you're a developer, you can host your own server.
              </Trans>
            )}{' '}
            <InlineLinkText
              label={_(msg`Learn more about self hosting your PDS.`)}
              to="https://atproto.com/guides/self-hosting">
              <Trans>Learn more.</Trans>
            </InlineLinkText>
          </Text>
        </View>

        <View style={gtMobile && [a.flex_row, a.justify_end]}>
          <Button
            testID="doneBtn"
            variant="solid"
            color="primary"
            size={platform({
              native: 'large',
              web: 'small',
            })}
            onPress={() => control.close()}
            label={_(msg`Done`)}>
            <ButtonText>
              <Trans>Done</Trans>
            </ButtonText>
          </Button>
        </View>
      </View>
    </Dialog.ScrollableInner>
  )
}

/**
 * Live status line under the suggestion list (PRD §3.2). `probing` spins
 * while results stream in; `done` is the target-met terminal state (list is
 * complete, nothing to show); `exhausted` is the terminal state when the
 * whole roster was checked without reaching the target; `unavailable`
 * degrades to manual input. Never blocks the manual path.
 */
function PdsProbeStatus({
  phase,
  hasResults,
}: {
  phase: PdsProbePhase
  hasResults: boolean
}) {
  const t = useTheme()
  if (phase === 'unavailable') {
    return (
      <Text style={[a.text_sm, t.atoms.text_contrast_medium]}>
        <Trans>
          Could not load the provider list. You can enter a server address
          manually.
        </Trans>
      </Text>
    )
  }
  if (phase === 'exhausted') {
    return (
      <Text style={[a.text_sm, t.atoms.text_contrast_medium]}>
        <Trans>Checked all known providers.</Trans>
      </Text>
    )
  }
  // 'done': target met — the list is complete, no status line needed.
  if (phase === 'done') {
    return null
  }
  return (
    <View style={[a.flex_row, a.align_center, a.gap_xs, a.mt_xs]}>
      <Loader size="sm" />
      <Text style={[a.text_sm, t.atoms.text_contrast_medium]}>
        {hasResults ? (
          <Trans>Looking for more providers…</Trans>
        ) : (
          <Trans>Testing providers…</Trans>
        )}
      </Text>
    </View>
  )
}

/**
 * Measured RTT only. The provider's handle domain used to be shown here too,
 * but PDS domains usually ARE the handle domain, so it was redundant and
 * wrapped long rows on mobile (user decision 2026-12-18). Data-only, no i18n.
 */
function pdsSuggestionMeta(result: PdsProbeResult): string {
  return `${Math.round(result.rtt)} ms`
}
