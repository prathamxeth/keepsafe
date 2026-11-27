import type { Config } from 'tailwindcss';

// Every colour resolves to a CSS variable declared in app/globals.css, the single place the design
// tokens live. The values are estimates made by eye.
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
      },
    },
  },
  plugins: [],
};

export default config;
