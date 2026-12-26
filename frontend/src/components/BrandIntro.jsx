import { useEffect, useState } from 'react';

const storageKey = 'inventiq.introSeen';
let seen = false;

function shouldPlay() {
  if (seen || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  try {
    return !sessionStorage.getItem(storageKey);
  } catch {
    return true;
  }
}

export function BrandIntro({ bypass, children }) {
  const [active, setActive] = useState(() => !bypass && shouldPlay());
  const visible = active && !bypass;

  useEffect(() => {
    seen = true;
    try {
      sessionStorage.setItem(storageKey, '1');
    } catch {
      // The in-memory flag still covers navigation with storage disabled.
    }
    if (!visible) return;
    const finish = () => setActive(false);
    const onKey = event => {
      if (event.key === 'Escape') finish();
    };
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (motion.matches) finish();
    motion.addEventListener('change', finish);
    window.addEventListener('keydown', onKey);
    const timer = window.setTimeout(finish, 3800);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
      motion.removeEventListener('change', finish);
    };
  }, [visible]);

  return (
    <>
      {visible && (
        <section className="brand-intro" aria-label="Inventiq">
          <div className="intro-content">
            <div className="intro-icon"><img src="/inventiq.png" alt="" /></div>
            <div className="intro-name">INVENTIQ</div>
            <div className="intro-description">INVENTORY INTELLIGENCE</div>
            <h1>Welcome to Inventiq</h1>
            <p>Every item. Every movement. In control.</p>
          </div>
          <button type="button" onClick={() => setActive(false)}>Skip intro</button>
        </section>
      )}
      <div inert={visible} className={visible ? 'intro-behind' : undefined}>{children}</div>
    </>
  );
}
