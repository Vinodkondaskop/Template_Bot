/** Simple generated logos for the mock site and the built-in simulation (no real hospital artwork). */
import sharp from 'sharp';

export async function makeLogo(text: string, color: string, shape: 'circle' | 'shield' = 'circle'): Promise<string> {
  const outline = shape === 'circle'
    ? `<circle cx="100" cy="100" r="92" fill="${color}"/><circle cx="100" cy="100" r="78" fill="none" stroke="#fff" stroke-width="5"/>`
    : `<path d="M100 8 L180 38 V100 C180 150 145 182 100 194 C55 182 20 150 20 100 V38 Z" fill="${color}"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200">${outline}
    <text x="100" y="${shape === 'circle' ? 118 : 122}" font-family="Arial, Helvetica, sans-serif" font-size="${text.length > 3 ? 40 : 56}" font-weight="700" fill="#fff" text-anchor="middle">${text}</text></svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}
