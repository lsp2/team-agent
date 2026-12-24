/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: ['class'],
  content: ['./index.html', './src/**/*.{ts,tsx}', './node_modules/streamdown/dist/**/*.{js,mjs}'],
  theme: {
    extend: {
      colors: {
        background: '#ffffff',
        foreground: '#1d2738',
        card: { DEFAULT: '#ffffff', foreground: '#1d2738' },
        popover: { DEFAULT: '#ffffff', foreground: '#1d2738' },
        primary: { DEFAULT: '#345ac8', foreground: '#ffffff' },
        secondary: { DEFAULT: '#f1f3f8', foreground: '#46546a' },
        muted: { DEFAULT: '#f6f7fa', foreground: '#59677b' },
        accent: { DEFAULT: '#edf2ff', foreground: '#264cac' },
        destructive: { DEFAULT: '#b42336', foreground: '#ffffff' },
        border: '#e1e5ed',
        input: '#cbd2df',
        ring: '#345ac8',
        sidebar: {
          DEFAULT: '#ffffff',
          foreground: '#1d2738',
          primary: '#345ac8',
          'primary-foreground': '#ffffff',
          accent: '#edf2ff',
          'accent-foreground': '#264cac',
          border: '#e1e5ed',
          ring: '#345ac8',
        },
        chart: { 1: '#345ac8', 2: '#4f7ae0', 3: '#6f9bf0', 4: '#9bbcf7', 5: '#c7d9fc' },
      },
      borderRadius: {
        xl: 'calc(var(--radius) + 4px)',
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
      keyframes: {
        'accordion-down': {
          from: { height: '0' },
          to: { height: 'var(--accordion-panel-height, var(--radix-accordion-content-height))' },
        },
        'accordion-up': {
          from: { height: 'var(--accordion-panel-height, var(--radix-accordion-content-height))' },
          to: { height: '0' },
        },
      },
      animation: {
        'accordion-down': 'accordion-down 0.2s ease-out',
        'accordion-up': 'accordion-up 0.2s ease-out',
      },
      fontFamily: { sans: ['Inter', '"Microsoft YaHei"', '"PingFang SC"', 'Arial', 'sans-serif'] },
    },
  },
  plugins: [require('tailwindcss-animate')],
}
