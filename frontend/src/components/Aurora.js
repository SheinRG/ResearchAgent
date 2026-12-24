"use client";

import { useLayoutEffect, useRef } from "react";

/**
 * One beam of light crossing the window, styled under "Aurora" in globals.css.
 *
 * It can be rendered more than once: AppLayout draws it behind everything, and
 * the thread header draws it again on its own opaque strip so scrolled text is
 * hidden while the light appears to carry on. Every copy is fixed to the
 * viewport and started at the same instant, so they line up exactly.
 */
export default function Aurora() {
  const beamRef = useRef(null);

  useLayoutEffect(() => {
    // Time zero of the page's clock, rather than whenever this copy mounted.
    beamRef.current?.getAnimations?.().forEach((a) => {
      a.startTime = 0;
    });
  }, []);

  return (
    <div className="aurora" aria-hidden="true">
      <div className="aurora-beam" ref={beamRef} />
    </div>
  );
}
