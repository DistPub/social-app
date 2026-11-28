const createExpoWebpackConfigAsync = require('@expo/webpack-config')
const {withAlias} = require('@expo/webpack-config/addons')
const ReactRefreshWebpackPlugin = require('@pmmmwh/react-refresh-webpack-plugin')
const {BundleAnalyzerPlugin} = require('webpack-bundle-analyzer')
const {sentryWebpackPlugin} = require('@sentry/webpack-plugin')
const {execSync} = require('child_process')
const {version} = require('./package.json')

const GENERATE_STATS = process.env.EXPO_PUBLIC_GENERATE_STATS === '1'
const OPEN_ANALYZER = process.env.EXPO_PUBLIC_OPEN_ANALYZER === '1'

/**
 * Build-time git info for the About screen ("build <hash> · <date>").
 * Deterministic per commit: the date is the commit's committer date, not the
 * build wall clock. Falls back to empty (About falls back to semver display)
 * when git is unavailable (e.g. source archive builds).
 */
function getGitBuildInfo() {
  try {
    const commit = execSync('git rev-parse HEAD').toString().trim()
    const commitDate = new Date(
      execSync('git log -1 --format=%cI').toString().trim(),
    ).toISOString()
    return {commit, commitDate}
  } catch {
    return {commit: '', commitDate: ''}
  }
}
const GIT_BUILD_INFO = getGitBuildInfo()
// CI normally provides the full commit hash; fill it in for local builds so
// APP_METADATA stops showing "dev".
if (!process.env.EXPO_PUBLIC_BUNDLE_IDENTIFIER && GIT_BUILD_INFO.commit) {
  process.env.EXPO_PUBLIC_BUNDLE_IDENTIFIER = GIT_BUILD_INFO.commit
}

const reactNativeWebWebviewConfiguration = {
  test: /postMock.html$/,
  use: {
    loader: 'file-loader',
    options: {
      name: '[name].[ext]',
    },
  },
}

module.exports = async function (env, argv) {
  let config = await createExpoWebpackConfigAsync(env, argv)
  config = withAlias(config, {
    'react-native$': 'react-native-web',
    'react-native-webview': 'react-native-web-webview',
    // Force ESM version
    'unicode-segmenter/grapheme': require
      .resolve('unicode-segmenter/grapheme')
      .replace(/\.cjs$/, '.js'),
    'react-native-gesture-handler': false, // RNGH should not be used on web, so let's cause a build error if it sneaks in
    '@sentry-internal/replay': false, // not used, ~300kb of dead weight
  })
  config.module.rules = [
    ...(config.module.rules || []),
    reactNativeWebWebviewConfiguration,
  ]
  if (env.mode === 'development') {
    config.plugins.push(new ReactRefreshWebpackPlugin())
    // Reap zombie HMR WebSocket connections that linger after refresh.
    // Without this, dead sockets exhaust the browser's per-origin connection
    // pool and the dev server stops responding.
    config.devServer.onListening = devServer => {
      devServer.server.on('connection', socket => {
        socket.setTimeout(10000)
        socket.on('timeout', () => socket.destroy())
      })
    }
  } else {
    // Support static CDN for chunks
    config.output.publicPath = 'auto'
  }
  config.output.publicPath = '/'

  // Explicit defines for the git build info (kept independent of the expo
  // env-var inlining so the values survive even if that plugin's read
  // timing changes).
  config.plugins.push(
    new (require('webpack').DefinePlugin)({
      'process.env.EXPO_PUBLIC_BUNDLE_IDENTIFIER': JSON.stringify(
        process.env.EXPO_PUBLIC_BUNDLE_IDENTIFIER,
      ),
      'process.env.EXPO_PUBLIC_BUNDLE_COMMIT_DATE': JSON.stringify(
        GIT_BUILD_INFO.commitDate,
      ),
    }),
  )

  if (GENERATE_STATS || OPEN_ANALYZER) {
    config.plugins.push(
      new BundleAnalyzerPlugin({
        openAnalyzer: OPEN_ANALYZER,
        generateStatsFile: true,
        statsFilename: '../stats.json',
        analyzerMode: OPEN_ANALYZER ? 'server' : 'json',
        defaultSizes: 'parsed',
      }),
    )
  }
  if (process.env.SENTRY_AUTH_TOKEN) {
    config.plugins.push(
      sentryWebpackPlugin({
        org: 'blueskyweb',
        project: 'app',
        authToken: process.env.SENTRY_AUTH_TOKEN,
        release: {
          // fallback needed for Render.com deployments
          name: process.env.SENTRY_RELEASE || version,
          dist: process.env.SENTRY_DIST,
        },
      }),
    )
  }
  return config
}
