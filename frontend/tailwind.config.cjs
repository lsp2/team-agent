/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{ts,vue}'],
  theme: {
    extend: {
      colors: {
        background: '#f4f6f4', foreground: '#182c31', border: '#dbe2dc',
        input: '#c1cec5', ring: '#597a48',
        card: { DEFAULT: '#ffffff', foreground: '#182c31' },
        primary: { DEFAULT: '#254c40', foreground: '#ffffff' },
        secondary: { DEFAULT: '#e8f0e3', foreground: '#355143' },
        muted: { DEFAULT: '#f2f5ef', foreground: '#5c7066' },
        accent: { DEFAULT: '#e2ecd8', foreground: '#274331' },
        destructive: { DEFAULT: '#a63838', foreground: '#ffffff' },
        sidebar: { DEFAULT: '#142e32', muted: '#b5c8c5', active: '#cde4ae', hover: '#274549' },
      },
      fontFamily: { sans: ['Inter', '"Microsoft YaHei"', 'Arial', 'sans-serif'] },
    },
  },
  plugins: [],
}
