import React, { useEffect, useRef, useState } from 'react';

// One observer per scrolling container. Retain the measured box and anchor
// for search/replies while unmounting costly markdown, avatars and albums.
const observers = new WeakMap();
function observe(node, update) {
  const root = node.parentElement;
  let pool = observers.get(root);
  if (!pool) {
    const listeners = new Map();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) listeners.get(entry.target)?.(entry);
    }, { root, rootMargin: '900px 0px' });
    pool = { listeners, observer };
    observers.set(root, pool);
  }
  pool.listeners.set(node, update);
  pool.observer.observe(node);
  return () => {
    pool.observer.unobserve(node);
    pool.listeners.delete(node);
    if (!pool.listeners.size) {
      pool.observer.disconnect();
      observers.delete(root);
    }
  };
}

export function MessageSlot({ id, enabled, children }) {
  const ref = useRef(null);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (!enabled || !window.IntersectionObserver) return;
    const node = ref.current;
    return observe(node, entry => {
      if (entry.isIntersecting) {
        setHeight(0);
        return;
      }
      if (!entry.rootBounds?.height || node.contains(document.activeElement)
          || node.querySelector('textarea,[contenteditable=true]')
          || [...node.querySelectorAll('audio,video')].some(media => !media.paused && !media.loop)) return;
      if (entry.boundingClientRect.height > 0) setHeight(entry.boundingClientRect.height);
    });
  }, [enabled]);
  const spacer = enabled && height > 0;
  return <div id={id} ref={ref} className="message-slot" style={spacer ? {height} : undefined}>
    {!spacer && children()}
  </div>;
}
