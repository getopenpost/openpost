import { ImageZoom } from "fumadocs-ui/components/image-zoom";
import { publicImageSize } from "@/lib/image-size";

type ScreenshotProps = {
  /** Light image under `/docs/assets/screenshots/`. */
  src: string;
  /** Matching dark image. */
  darkSrc?: string;
  alt: string;
  /** What the reader should notice. */
  caption?: string;
};

/** A product screenshot with a light and dark pair, a caption and click-to-zoom. */
export function Screenshot({ src, darkSrc, alt, caption }: ScreenshotProps) {
  const { width, height } = publicImageSize(src) ?? { width: 1600, height: 1000 };
  const image = (source: string) => (
    <ImageZoom src={source} alt={alt} width={width} height={height} loading="lazy" />
  );
  return (
    <figure className="op-screenshot">
      <div className="op-screenshot-frame">
        {darkSrc ? (
          <>
            <div className="dark:hidden">{image(src)}</div>
            <div className="hidden dark:block">{image(darkSrc)}</div>
          </>
        ) : (
          image(src)
        )}
      </div>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}
