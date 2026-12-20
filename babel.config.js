module.exports = function (api) {
  api.cache(true);
  const isProduction = process.env.EXPO_PUBLIC_APP_ENV === 'production';
  return {
    presets: ['babel-preset-expo'],
    plugins: [
      // Remove console.log (and info/debug) in production builds only.
      // console.error and console.warn are kept for crash reporting.
      ...(isProduction
        ? [['transform-remove-console', { exclude: ['error', 'warn'] }]]
        : []),
    ],
  };
};
