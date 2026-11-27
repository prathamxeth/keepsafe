import type { Config } from 'tailwindcss';

// Every colour resolves to a CSS variable declared in app/globals.css, the single place the design
// tokens live. Values read from the reference image are estimates made by eye.
const config: Config = {
  content: ['./app/**/*.{ts,tsx,mdx}', './components/**/*.{ts,tsx,mdx}', './vendor/**/*.{js,tsx}'],
  theme: {
    extend: {
      colors: {
        pt: {
          sky: 'var(--pt-sky-primary)',
          primary: 'var(--pt-primary)',
          deep: 'var(--pt-deep-azure)',
          mist: 'var(--pt-mist)',
          cloud: 'var(--pt-cloud)',
          white: 'var(--pt-white)',
          zenith: 'var(--pt-sky-zenith)',
          upper: 'var(--pt-sky-upper)',
          'sky-mid': 'var(--pt-sky-mid)',
          'sky-low': 'var(--pt-sky-low)',
          haze: 'var(--pt-sky-haze)',
          'cloud-shade': 'var(--pt-cloud-shade)',
          chrome: 'var(--pt-chrome-bar-bottom)',
          'chrome-strip': 'var(--pt-chrome-strip-bottom)',
          border: 'var(--pt-chrome-border)',
          frame: 'var(--pt-chrome-frame)',
          ink: 'var(--pt-ink)',
          secondary: 'var(--pt-secondary)',
          active: 'var(--pt-active)',
          expiring: 'var(--pt-expiring)',
          hike: 'var(--pt-hike)',
          expired: 'var(--pt-expired)',
        },
      },
      fontFamily: {
        sans: ['ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 0 0 rgba(255, 255, 255, 0.72) inset, 0 10px 28px -14px rgba(37, 83, 135, 0.34)',
        browser: 'var(--pt-window-shadow)',
      },
    },
  },
  plugins: [],
};

export default config;
