// Canonical Alp and Alp Hub brand marks and lockups, sourced directly from
// `assets/brand/` (see `assets/brand/README.md`).

import type * as React from "react";
import hubLockupSvg from "../../../../assets/brand/lockups/hub-white.svg?raw";
import alpHubLockupSvg from "../../../../assets/brand/lockups/paseo-hub-white.svg?raw";
import alpLockupSvg from "../../../../assets/brand/lockups/alp-white.svg?raw";
import alpHubMarkSvg from "../../../../assets/brand/marks/paseo-hub-white.svg?raw";
import alpMarkSvg from "../../../../assets/brand/marks/alp-white.svg?raw";

interface ParsedMark {
  width: number;
  height: number;
  viewBox: string;
  path: string;
  strokeWidth: number;
}

interface ParsedLockup extends ParsedMark {
  wordmarkPath: string;
}

function readAttr(tag: string, name: string, source: string): string {
  const match = tag.match(new RegExp(`${name}="([^"]+)"`));
  if (!match) {
    throw new Error(`Missing ${name} attribute in canonical brand SVG (${source})`);
  }
  return match[1];
}

function parseSvgHeader(svg: string, source: string) {
  const svgTag = svg.match(/<svg\b[^>]*>/)?.[0];
  if (!svgTag) {
    throw new Error(`Missing <svg> root in canonical brand SVG (${source})`);
  }
  const paths = [...svg.matchAll(/<path\b[^>]*\/?>/g)].map((m) => m[0]);
  return {
    width: Number(readAttr(svgTag, "width", source)),
    height: Number(readAttr(svgTag, "height", source)),
    viewBox: readAttr(svgTag, "viewBox", source),
    paths,
  };
}

function parseMark(svg: string, source: string): ParsedMark {
  const { width, height, viewBox, paths } = parseSvgHeader(svg, source);
  if (paths.length !== 1) {
    throw new Error(`Expected 1 path in brand mark SVG (${source}), found ${paths.length}`);
  }
  return {
    width,
    height,
    viewBox,
    path: readAttr(paths[0], "d", source),
    strokeWidth: Number(readAttr(paths[0], "stroke-width", source)),
  };
}

// The Alp wordmark SVGs carry one filled path (see assets/brand/build-alp-icons.mjs).
function parseWordmark(svg: string, source: string): ParsedMark {
  const { width, height, viewBox, paths } = parseSvgHeader(svg, source);
  if (paths.length !== 1) {
    throw new Error(`Expected 1 path in brand wordmark SVG (${source}), found ${paths.length}`);
  }
  return { width, height, viewBox, path: readAttr(paths[0], "d", source), strokeWidth: 0 };
}

function parseLockup(svg: string, source: string): ParsedLockup {
  const { width, height, viewBox, paths } = parseSvgHeader(svg, source);
  if (paths.length !== 2) {
    throw new Error(`Expected 2 paths in brand lockup SVG (${source}), found ${paths.length}`);
  }
  return {
    width,
    height,
    viewBox,
    path: readAttr(paths[0], "d", source),
    strokeWidth: Number(readAttr(paths[0], "stroke-width", source)),
    wordmarkPath: readAttr(paths[1], "d", source),
  };
}

const ALP_MARK = parseWordmark(alpMarkSvg, "marks/alp-white.svg");
const ALP_HUB_MARK = parseMark(alpHubMarkSvg, "marks/paseo-hub-white.svg");
const ALP_LOCKUP = parseWordmark(alpLockupSvg, "lockups/alp-white.svg");
const ALP_HUB_LOCKUP = parseLockup(alpHubLockupSvg, "lockups/paseo-hub-white.svg");
const HUB_LOCKUP = parseLockup(hubLockupSvg, "lockups/hub-white.svg");

function BrandMark({ asset, props }: { asset: ParsedMark; props: React.SVGProps<SVGSVGElement> }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={asset.width}
      height={asset.height}
      viewBox={asset.viewBox}
      fill="none"
      aria-hidden="true"
      {...props}
    >
      <path
        d={asset.path}
        stroke="currentColor"
        strokeWidth={asset.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Optical horizontal tightening (in 144-unit lockup coordinates) for display-scale lockups.
 * Canonical lockups have a ~91-unit ink-to-ink gap calibrated for ~18–22px header sizes; at
 * 36–48px display sizes that gap reads ~25–30px wide, so `size="display"` pulls the wordmark
 * 44 units closer (~14–16px visual gap, ~1/3 of the mark width) and trims the viewBox to match.
 */
const DISPLAY_GAP_TIGHTEN_UNITS = 44;

export interface BrandLockupProps extends React.SVGProps<SVGSVGElement> {
  /** Optical spacing scale: `"default"` for small UI/header lockups, `"display"` for large headings. */
  size?: "default" | "display";
}

function WordmarkSvg({
  asset,
  props,
}: {
  asset: ParsedMark;
  props: React.SVGProps<SVGSVGElement>;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={asset.width}
      height={asset.height}
      viewBox={asset.viewBox}
      fill="none"
      aria-hidden="true"
      {...props}
    >
      <path d={asset.path} fill="currentColor" />
    </svg>
  );
}

function BrandLockup({ asset, props }: { asset: ParsedLockup; props: BrandLockupProps }) {
  const { size = "default", ...svgProps } = props;
  const tighten = size === "display" ? DISPLAY_GAP_TIGHTEN_UNITS : 0;
  const width = asset.width - tighten;
  const viewBox = tighten > 0 ? `0 0 ${width} ${asset.height}` : asset.viewBox;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={width}
      height={asset.height}
      viewBox={viewBox}
      fill="none"
      aria-hidden="true"
      {...svgProps}
    >
      <path
        d={asset.path}
        stroke="currentColor"
        strokeWidth={asset.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d={asset.wordmarkPath}
        fill="currentColor"
        transform={tighten > 0 ? `translate(-${tighten} 0)` : undefined}
      />
    </svg>
  );
}

/** Canonical Alp mark: the lowercase "alp" wordmark (700x700 viewBox, filled with currentColor). */
export function AlpMark(props: React.SVGProps<SVGSVGElement>) {
  return <WordmarkSvg asset={ALP_MARK} props={props} />;
}

/** Canonical Alp Hub five-petal flower mark (700x700 viewBox, stroked with currentColor). */
export function AlpHubMark(props: React.SVGProps<SVGSVGElement>) {
  return <BrandMark asset={ALP_HUB_MARK} props={props} />;
}

/** Canonical Alp lockup: the "alp" wordmark at the shared 144-unit lockup height. */
export function AlpLockup({ size: _size, ...props }: BrandLockupProps) {
  return <WordmarkSvg asset={ALP_LOCKUP} props={props} />;
}

/** Canonical Alp Hub lockup (flower mark + Plus Jakarta Sans SemiBold). */
export function AlpHubLockup(props: BrandLockupProps) {
  return <BrandLockup asset={ALP_HUB_LOCKUP} props={props} />;
}

/** Canonical Hub lockup (flower mark + "Hub"), used where Alp is already on screen. */
export function HubLockup(props: BrandLockupProps) {
  return <BrandLockup asset={HUB_LOCKUP} props={props} />;
}
