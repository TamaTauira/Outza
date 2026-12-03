import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: ['class'],
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
        display: ['var(--font-display)', 'var(--font-sans)', 'sans-serif'],
        mono: ['var(--font-sans)', 'ui-monospace', 'monospace'],
      },
      fontSize: {
        xs: ['13px', { lineHeight: '16px' }],
        caption: ['12px', { lineHeight: '16px' }],
        small: ['14px', { lineHeight: '20px' }],
        body: ['16px', { lineHeight: '24px' }],
        lead: ['18px', { lineHeight: '28px' }],
        h3: ['clamp(18px, 1rem + 0.4vw, 20px)', { lineHeight: '1.3', fontWeight: '600' }],
        /* N1 type-scale tokens (audit v3): flat token sizes, no fluid clamps —
           --h2 is 24px, --h1 is 32px, --h1-marketing is 36px and
           --section-head is 16px at every width (app/design-tokens.css). */
        h2: ['var(--h2)', { lineHeight: '1.15', letterSpacing: '-0.02em', fontWeight: '700' }],
        h1: ['var(--h1)', { lineHeight: '1.05', letterSpacing: '-0.025em', fontWeight: '700' }],
        'h1-marketing': ['var(--h1-marketing)', { lineHeight: '1.05', letterSpacing: '-0.025em', fontWeight: '700' }],
        'section-head': ['var(--section-head)', { lineHeight: '1.25', fontWeight: '600' }],
        display: ['var(--h1-marketing)', { lineHeight: '1', letterSpacing: '-0.03em', fontWeight: '800' }],
      },
      backgroundImage: {
        'gradient-radial': 'radial-gradient(var(--tw-gradient-stops))',
        'gradient-conic':
          'conic-gradient(from 180deg at 50% 50%, var(--tw-gradient-stops))',
      },
      spacing: {
        card: 'var(--vp-card-pad-md)',
        'card-sm': 'var(--vp-card-pad-sm)',
        'card-lg': 'var(--vp-card-pad-lg)',
        hero: 'var(--vp-hero-gap)',
        section: 'var(--vp-section)',
      },
      height: {
        control: 'var(--vp-control-h)',
        'control-lg': 'var(--vp-control-h-lg)',
      },
      width: {
        control: 'var(--vp-control-h)',
      },
      minHeight: {
        control: 'var(--vp-control-h)',
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
        control: 'var(--vp-radius-control)',
        card: 'var(--vp-radius-card)',
        hero: 'var(--vp-radius-hero)',
      },
      boxShadow: {
        'vp-sm': 'var(--vp-shadow-sm)',
        'vp-md': 'var(--vp-shadow-md)',
        'vp-lg': 'var(--vp-shadow-lg)',
      },
      colors: {
        background: 'hsl(var(--background))',
        free: 'hsl(var(--free))',
        foreground: 'hsl(var(--foreground))',
        card: {
          DEFAULT: 'hsl(var(--card))',
          foreground: 'hsl(var(--card-foreground))',
        },
        popover: {
          DEFAULT: 'hsl(var(--popover))',
          foreground: 'hsl(var(--popover-foreground))',
        },
        primary: {
          DEFAULT: 'hsl(var(--primary))',
          foreground: 'hsl(var(--primary-foreground))',
          ink: 'hsl(var(--primary-ink))',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary))',
          foreground: 'hsl(var(--secondary-foreground))',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted))',
          foreground: 'hsl(var(--muted-foreground))',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent))',
          foreground: 'hsl(var(--accent-foreground))',
        },
        destructive: {
          DEFAULT: 'hsl(var(--destructive))',
          foreground: 'hsl(var(--destructive-foreground))',
        },
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        'brand-orange': 'var(--vp-brand-orange)',
        'brand-pink': 'var(--vp-brand-pink)',
        'on-primary': 'var(--vp-on-primary)',
        chart: {
          '1': 'hsl(var(--chart-1))',
          '2': 'hsl(var(--chart-2))',
          '3': 'hsl(var(--chart-3))',
          '4': 'hsl(var(--chart-4))',
          '5': 'hsl(var(--chart-5))',
        },
      },
      keyframes: {
        'accordion-down': {
          from: {
            height: '0',
          },
          to: {
            height: 'var(--radix-accordion-content-height)',
          },
        },
        'accordion-up': {
          from: {
            height: 'var(--radix-accordion-content-height)',
          },
          to: {
            height: '0',
          },
        },
        'fade-in': {
          from: { opacity: '0', transform: 'translateY(8px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        'fade-out': {
          from: { opacity: '1' },
          to: { opacity: '0' },
        },
      },
      transitionDuration: {
        fast: 'var(--duration-fast)',
        normal: 'var(--duration-normal)',
        slow: 'var(--duration-slow)',
      },
      animation: {
        'accordion-down': 'accordion-down 0.2s ease-out',
        'accordion-up': 'accordion-up 0.2s ease-out',
        'fade-in': 'fade-in 0.4s ease-out',
        'fade-out': 'fade-out 0.2s ease-out',
      },
    },
  },
  plugins: [require('tailwindcss-animate')],
};
export default config;
