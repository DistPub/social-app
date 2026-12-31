import {View} from 'react-native'
import {msg, Trans} from '@lingui/macro'
import {useLingui} from '@lingui/react'

import {useWebPushSettings} from '#/lib/notifications/web-push-hooks'
import {
  type AllNavigatorParams,
  type NativeStackScreenProps,
} from '#/lib/routes/types'
import {useNotificationSettingsQuery} from '#/state/queries/notifications/settings'
import {atoms as a, useTheme} from '#/alf'
import {Admonition} from '#/components/Admonition'
import * as Toggle from '#/components/forms/Toggle'
import * as Layout from '#/components/Layout'
import {IS_WEB} from '#/env'
import * as SettingsList from '../components/SettingsList'

type Props = NativeStackScreenProps<AllNavigatorParams, 'NotificationSettings'>
export function NotificationSettingsScreen({}: Props) {
  const {isError} = useNotificationSettingsQuery()

  return (
    <Layout.Screen>
      <Layout.Header.Outer>
        <Layout.Header.BackButton />
        <Layout.Header.Content>
          <Layout.Header.TitleText>
            <Trans>Notifications</Trans>
          </Layout.Header.TitleText>
        </Layout.Header.Content>
        <Layout.Header.Slot />
      </Layout.Header.Outer>
      <Layout.Content>
        <SettingsList.Container>
          {IS_WEB && <WebPushSettingsItem />}
          {isError && (
            <View style={[a.px_lg, a.pb_md]}>
              <Admonition type="error">
                <Trans>Failed to load notification settings.</Trans>
              </Admonition>
            </View>
          )}
        </SettingsList.Container>
      </Layout.Content>
    </Layout.Screen>
  )
}

function WebPushSettingsItem() {
  const {_} = useLingui()
  const t = useTheme()
  const {support, enabled, busy, toggle} = useWebPushSettings()

  if (!support.supported) {
    return (
      <>
        <SettingsList.Item>
          <SettingsList.ItemText style={[t.atoms.text_contrast_medium]}>
            {support.reason === 'ios-not-installed' ? (
              <Trans>
                Add the app to your home screen to enable push notifications
              </Trans>
            ) : support.reason === 'permission-denied' ? (
              <Trans>
                Notifications are blocked. Enable them in your browser settings.
              </Trans>
            ) : support.reason === 'missing-vapid-key' ? (
              <Trans>Push notifications are not configured.</Trans>
            ) : (
              <Trans>
                Push notifications are not supported in this browser.
              </Trans>
            )}
          </SettingsList.ItemText>
        </SettingsList.Item>
        <SettingsList.Divider />
      </>
    )
  }

  return (
    <>
      <SettingsList.Item>
        <Toggle.Item
          type="checkbox"
          value={enabled}
          onChange={toggle}
          disabled={busy}
          label={_(msg`Browser push notifications`)}
          style={[a.flex_1, a.py_md, a.justify_between, a.gap_sm]}>
          <Toggle.LabelText style={[t.atoms.text, a.text_md, a.flex_1]}>
            <Trans>Browser push notifications</Trans>
          </Toggle.LabelText>
          <Toggle.Switch />
        </Toggle.Item>
      </SettingsList.Item>
      <SettingsList.Divider />
    </>
  )
}
