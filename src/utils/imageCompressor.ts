/**
 * Client-side lightweight image compressor for fast OCR and minimal bandwidth usage.
 * Maintains full medical text legibility while reducing image file size by up to 85%.
 */
export async function compressImageIfNeeded(
  file: File,
  maxDimension = 2200,
  quality = 0.9,
): Promise<File> {
  if (
    !file.type.startsWith('image/') ||
    typeof Image === 'undefined' ||
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return file;
  }

  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      const shortSide = Math.min(width, height);
      const longSide = Math.max(width, height);
      const aspectRatio = shortSide > 0 ? longSide / shortSide : 1;

      if (width <= maxDimension && height <= maxDimension) {
        if (file.size < 500 * 1024) {
          resolve(file);
          return;
        }
      } else if (aspectRatio > 2.2) {
        // Tall stitched screenshot or panoramic lab printout: protect short-axis sharpness so columns stay legible
        const shortCap = Math.min(shortSide, maxDimension);
        const longCap = Math.max(6400, maxDimension);
        const scale = Math.min(1, shortCap / shortSide, longCap / longSide);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      } else if (width > height) {
        height = Math.round((height * maxDimension) / width);
        width = maxDimension;
      } else {
        width = Math.round((width * maxDimension) / height);
        height = maxDimension;
      }

      // Guard WebView canvas limits (~12 MP) while maximizing readable table detail
      const maxPixels = 12_000_000;
      if (width * height > maxPixels) {
        const pixelScale = Math.sqrt(maxPixels / (width * height));
        width = Math.round(width * pixelScale);
        height = Math.round(height * pixelScale);
      }

      if (width <= 0 || height <= 0) {
        resolve(file);
        return;
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');

      if (!ctx) {
        resolve(file);
        return;
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      canvas.toBlob(
        (blob) => {
          if (!blob) {
            resolve(file);
            return;
          }
          const compressedFile = new File([blob], file.name.replace(/\.[^/.]+$/, '.jpg'), {
            type: 'image/jpeg',
            lastModified: Date.now(),
          });
          resolve(compressedFile);
        },
        'image/jpeg',
        quality,
      );
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };

    img.src = url;
  });
}
