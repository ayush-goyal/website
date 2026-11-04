"use client";

import { DateTime } from "luxon";
import { ThemeToggle } from "./theme-toggle";
import { PixelLandscape } from "./pixel-footer/pixel-landscape";

export function Footer() {
  const currentYear = DateTime.now().year;

  return (
    <div className="relative left-1/2 h-[420px] w-screen -translate-x-1/2 overflow-hidden md:h-[500px]">
      <PixelLandscape className="absolute inset-0" />
      <div className="dark absolute inset-x-0 bottom-0">
        <div className="mx-auto flex max-w-screen-md items-center justify-between gap-3 px-6 pb-5 md:px-8">
          <p className="text-xs text-white/85">© {currentYear} ayush goyal</p>
          <ThemeToggle />
        </div>
      </div>
    </div>
  );
}
