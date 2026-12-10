import { useEffect, useRef } from 'react';
import { TURNSTILE_SITE_KEY, TURNSTILE_DEV_TOKEN } from '../lib/constants';

/**
 * Cloudflare Turnstile (invisible/managed bot protection).
 *
 * - When a site key is configured (VITE_TURNSTILE_SITE_KEY), it renders the real
 *   widget, emits the token via onToken, and resets whenever resetKey increments
 *   or the token expires (since Turnstile tokens are single-use).
 * - In development (no site key), it emits the dev token accepted only when
 *   TURNSTILE_DEV_BYPASS=true.
 */
export default function Turnstile({ onToken, onExpire, onError, resetKey = 0 }) {
  const cbRef = useRef({ onToken, onExpire, onError });
  const containerRef = useRef(null);
  const widgetId = useRef(null);

  useEffect(() => {
    cbRef.current = { onToken, onExpire, onError };
  }, [onToken, onExpire, onError]);

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) {
      cbRef.current.onToken?.(TURNSTILE_DEV_TOKEN);
      return undefined;
    }

    const scriptId = 'turnstile-script';
    const renderWidget = () => {
      if (!window.turnstile || !containerRef.current) return;
      widgetId.current = window.turnstile.render(containerRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        callback: (token) => cbRef.current.onToken?.(token),
        'expired-callback': () => {
          cbRef.current.onToken?.('');
          cbRef.current.onExpire?.();
          if (widgetId.current != null && window.turnstile) {
            window.turnstile.reset(widgetId.current);
          }
        },
        'error-callback': () => {
          cbRef.current.onToken?.('');
          cbRef.current.onError?.();
        },
      });
    };

    if (window.turnstile) {
      renderWidget();
    } else {
      let el = document.getElementById(scriptId);
      if (!el) {
        el = document.createElement('script');
        el.id = scriptId;
        el.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        el.async = true;
        el.defer = true;
        el.onload = renderWidget;
        document.body.appendChild(el);
      } else {
        el.addEventListener('load', renderWidget, { once: true });
      }
    }

    return () => {
      if (widgetId.current != null && window.turnstile) {
        window.turnstile.remove(widgetId.current);
        widgetId.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (resetKey <= 0) return;
    if (!TURNSTILE_SITE_KEY) {
      cbRef.current.onToken?.(TURNSTILE_DEV_TOKEN);
      return;
    }
    cbRef.current.onToken?.('');
    if (widgetId.current != null && window.turnstile) {
      window.turnstile.reset(widgetId.current);
    }
  }, [resetKey]);

  return <div ref={containerRef} className={TURNSTILE_SITE_KEY ? '' : 'hidden'} />;
}
