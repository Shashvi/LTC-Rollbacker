/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.{html,ts}'],
  theme: {
    extend: {
      fontFamily: {
        mono: ['"JetBrains Mono"', '"Fira Code"', '"Cascadia Code"', 'Consolas', 'monospace'],
      },
      colors: {
        // Industrial Hacker palette
        terminal: {
          bg:       '#0a0a0f',
          panel:    '#0f0f1a',
          border:   '#1a1a2e',
          muted:    '#2a2a3e',
          ghost:    '#3a3a50',
        },
        neon: {
          green:    '#00ff88',
          cyan:     '#00d4ff',
          amber:    '#ffaa00',
          red:      '#ff3355',
          purple:   '#bb44ff',
          lime:     '#aaff00',
        },
        surface: {
          DEFAULT:  'rgba(15, 15, 26, 0.85)',
          hover:    'rgba(26, 26, 46, 0.90)',
        },
      },
      boxShadow: {
        'neon-green':  '0 0 8px #00ff88, 0 0 24px rgba(0, 255, 136, 0.25)',
        'neon-cyan':   '0 0 8px #00d4ff, 0 0 24px rgba(0, 212, 255, 0.25)',
        'neon-amber':  '0 0 8px #ffaa00, 0 0 24px rgba(255, 170, 0, 0.25)',
        'neon-red':    '0 0 8px #ff3355, 0 0 24px rgba(255, 51, 85, 0.25)',
        'glass':       '0 4px 32px rgba(0, 0, 0, 0.6), inset 0 1px 0 rgba(255,255,255,0.04)',
      },
      backdropBlur: {
        glass: '12px',
      },
      animation: {
        'cursor-blink': 'blink 1s step-end infinite',
        'scan-line':    'scanline 8s linear infinite',
        'flicker':      'flicker 0.15s infinite',
      },
      keyframes: {
        blink: {
          '0%, 100%': { opacity: '1' },
          '50%':      { opacity: '0' },
        },
        scanline: {
          '0%':   { transform: 'translateY(-100%)' },
          '100%': { transform: 'translateY(100vh)' },
        },
        flicker: {
          '0%, 19%, 21%, 23%, 25%, 54%, 56%, 100%': { opacity: '1' },
          '20%, 24%, 55%':                           { opacity: '0.6' },
        },
      },
    },
  },
  plugins: [],
};
