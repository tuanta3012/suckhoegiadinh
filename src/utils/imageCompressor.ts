/**
 * Client-side image preparation that preserves fine text detail for OCR.
 */
export async function compressImageIfNeeded(
  file: File,
  maxDimension = 3600,
  quality = 0.96,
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
      if (aspectRatio > 2.2) {
        const shortCap = Math.min(shortSide, maxDimension);
        const longCap = Math.max(6400, maxDimension * 2);
        const scale = Math.min(1, shortCap / shortSide, longCap / longSide);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      } else {
        const scale = Math.min(1, maxDimension / longSide);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }

      const maxPixels = 16_000_000;
      if (width * height > maxPixels) {
        const pixelScale = Math.sqrt(maxPixels / (width * height));
        width = Math.max(1, Math.round(width * pixelScale));
        height = Math.max(1, Math.round(height * pixelScale));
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
      ctx.filter = 'contrast(1.06)';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      ctx.filter = 'none';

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
