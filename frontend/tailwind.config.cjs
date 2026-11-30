/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{ts,vue}'],
  theme: {
    extend: {
      colors: {
        background: '#f8f9fc', foreground: '#1d2738', border: '#e1e5ed',
        input: '#cbd2df', ring: '#345ac8',
        card: { DEFAULT: '#ffffff', foreground: '#1d2738' },
        primary: { DEFAULT: '#345ac8', foreground: '#ffffff' },
        secondary: { DEFAULT: '#f1f3f8', foreground: '#46546a' },
        muted: { DEFAULT: '#f6f7fa', foreground: '#59677b' },
        accent: { DEFAULT: '#edf2ff', foreground: '#264cac' },
        destructive: { DEFAULT: '#b42336', foreground: '#ffffff' },
      },
      fontFamily: { sans: ['Inter', '"Microsoft YaHei"', '"PingFang SC"', 'Arial', 'sans-serif'] },
    },
  },
  plugins: [],
}
