import {useRef, useState} from 'react'
import {Pressable, ScrollView, View} from 'react-native'
import {type AnimatedRef} from 'react-native-reanimated'
import {Image} from 'expo-image'
import {type AppBskyEmbedImages} from '@atproto/api'
import {msg} from '@lingui/macro'
import {useLingui} from '@lingui/react'

import {useLargeAltBadgeEnabled} from '#/state/preferences/large-alt-badge'
import {type Dimensions} from '#/view/com/lightbox/ImageViewing/@types'
import {atoms as a, useTheme} from '#/alf'
import {MediaInsetBorder} from '#/components/MediaInsetBorder'
import {PostEmbedViewContext} from '#/components/Post/Embed/types'
import {Text} from '#/components/Typography'

type OnPress = (
  index: number,
  containerRefs: AnimatedRef<any>[],
  fetchedDims: (Dimensions | null)[],
) => void

const MIN_ASPECT_RATIO = 0.5
const MAX_ASPECT_RATIO = 2

/**
 * Horizontal carousel for `app.bsky.embed.gallery` posts with more items
 * than the standard 4-image grid supports. Each page fills the container,
 * swiping is page-snapped, and tapping an image opens the lightbox.
 */
export function GalleryPager({
  images,
  onPress,
  onPressIn,
  viewContext,
}: {
  images: AppBskyEmbedImages.ViewImage[]
  onPress?: OnPress
  onPressIn?: (index: number) => void
  viewContext?: PostEmbedViewContext
}) {
  const t = useTheme()
  const {_} = useLingui()
  const largeAltBadge = useLargeAltBadgeEnabled()
  const [index, setIndex] = useState(0)
  const [width, setWidth] = useState(0)
  const thumbDimsRef = useRef<(Dimensions | null)[]>([])
  const hideBadges =
    viewContext === PostEmbedViewContext.FeedEmbedRecordWithMedia

  const first = images[0]
  let aspectRatio = 1
  if (first?.aspectRatio && first.aspectRatio.height > 0) {
    const ratio = first.aspectRatio.width / first.aspectRatio.height
    if (!Number.isNaN(ratio) && ratio > 0) {
      aspectRatio = Math.min(
        Math.max(ratio, MIN_ASPECT_RATIO),
        MAX_ASPECT_RATIO,
      )
    }
  }

  return (
    <View
      style={[a.rounded_md, a.overflow_hidden, t.atoms.bg_contrast_25]}
      onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 && (
        <ScrollView
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          onScroll={e => {
            const i = Math.round(e.nativeEvent.contentOffset.x / width)
            setIndex(Math.min(Math.max(i, 0), images.length - 1))
          }}
          scrollEventThrottle={16}>
          {images.map((image, i) => (
            <View key={image.thumb || i} style={{width, aspectRatio}}>
              <Pressable
                onPress={() => onPress?.(i, [], thumbDimsRef.current.slice())}
                onPressIn={onPressIn ? () => onPressIn(i) : undefined}
                style={[a.flex_1, a.overflow_hidden]}
                accessibilityRole="button"
                accessibilityLabel={image.alt || _(msg`Image`)}
                accessibilityHint="">
                <Image
                  source={{uri: image.thumb}}
                  style={[a.flex_1]}
                  contentFit="cover"
                  accessible={true}
                  accessibilityLabel={image.alt}
                  accessibilityHint=""
                  accessibilityIgnoresInvertColors
                  onLoad={e => {
                    thumbDimsRef.current[i] = {
                      width: e.source.width,
                      height: e.source.height,
                    }
                  }}
                  loading="lazy"
                />
                <MediaInsetBorder />
                {image.alt && !hideBadges ? (
                  <View
                    accessible={false}
                    style={[
                      a.absolute,
                      a.flex_row,
                      a.align_center,
                      a.rounded_xs,
                      t.atoms.bg_contrast_25,
                      {
                        gap: 3,
                        padding: 3,
                        bottom: a.p_xs.padding,
                        right: a.p_xs.padding,
                        opacity: 0.8,
                      },
                      largeAltBadge && [
                        {
                          gap: 4,
                          padding: 5,
                        },
                      ],
                    ]}>
                    <Text
                      style={[
                        a.font_bold,
                        largeAltBadge ? a.text_xs : {fontSize: 8},
                      ]}>
                      ALT
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            </View>
          ))}
        </ScrollView>
      )}
      {images.length > 1 && (
        <View
          accessible={false}
          pointerEvents="none"
          style={[
            a.absolute,
            a.flex_row,
            a.align_center,
            a.justify_center,
            a.gap_xs,
            {bottom: 10, left: 0, right: 0},
          ]}>
          {images.map((_, i) => (
            <View
              key={i}
              style={[
                a.rounded_full,
                {
                  width: 6,
                  height: 6,
                  backgroundColor: t.palette.white,
                  opacity: i === index ? 1 : 0.4,
                },
              ]}
            />
          ))}
        </View>
      )}
    </View>
  )
}
