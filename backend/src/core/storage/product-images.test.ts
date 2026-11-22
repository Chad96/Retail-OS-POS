import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { ValidationError } from '../errors/app-error.js';
import { newImagePath, processProductImage } from './product-images.js';

const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#cc3333' } });

async function rejection(input: Buffer): Promise<string> {
  try {
    await processProductImage(input);
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    return (error as Error).message;
  }
  throw new Error('expected the picture to be refused');
}

describe('processProductImage()', () => {
  it.each([
    ['JPEG', () => solid(300, 200).jpeg().toBuffer()],
    ['PNG', () => solid(300, 200).png().toBuffer()],
    ['WebP', () => solid(300, 200).webp().toBuffer()],
  ])('accepts a %s and stores it as WebP', async (_name, make) => {
    const result = await processProductImage(await make());
    const meta = await sharp(result.data).metadata();
    expect(meta.format).toBe('webp');
    expect([result.width, result.height]).toEqual([300, 200]);
    expect([meta.width, meta.height]).toEqual([300, 200]);
  });

  it('shrinks large pictures to fit 800 pixels, keeping the shape', async () => {
    const result = await processProductImage(await solid(2400, 1200).jpeg().toBuffer());
    expect([result.width, result.height]).toEqual([800, 400]);
  });

  it('never enlarges a small picture', async () => {
    const result = await processProductImage(await solid(120, 90).png().toBuffer());
    expect([result.width, result.height]).toEqual([120, 90]);
  });

  it('turns a sideways phone photo the right way up', async () => {
    // Stored 300x200 with EXIF orientation 6 (rotate 90 degrees): it should come out 200x300.
    const photo = await solid(300, 200).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const result = await processProductImage(photo);
    expect([result.width, result.height]).toEqual([200, 300]);
  });

  it('removes metadata such as the camera and the GPS position', async () => {
    const photo = await solid(300, 200)
      .jpeg()
      .withExif({ IFD0: { Copyright: 'Secret photographer', Make: 'SecretCam' } })
      .toBuffer();
    expect((await sharp(photo).metadata()).exif).toBeDefined();

    const result = await processProductImage(photo);
    const meta = await sharp(result.data).metadata();
    expect(meta.exif).toBeUndefined();
    expect(result.data.toString('latin1')).not.toContain('SecretCam');
    expect(result.data.toString('latin1')).not.toContain('Secret photographer');
  });

  it('does not trust the file name or declared type, only the bytes', async () => {
    // Plain text, HTML and a script are not pictures, whatever they are called.
    expect(await rejection(Buffer.from('hello, I am a text file'))).toContain('could not be read');
    expect(await rejection(Buffer.from('<html><script>alert(1)</script></html>'))).toContain(
      'could not be read',
    );
    expect(await rejection(Buffer.from('MZ\x90\x00\x03\x00\x00\x00 not really an exe'))).toContain(
      'could not be read',
    );
  });

  it('refuses pictures formats we do not accept, even though they are real pictures', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><rect width="10" height="10"/></svg>',
    );
    expect(await rejection(svg)).toContain('JPEG, PNG or WebP');
    expect(await rejection(await solid(20, 20).gif().toBuffer())).toContain('JPEG, PNG or WebP');
    expect(await rejection(await solid(20, 20).tiff().toBuffer())).toContain('JPEG, PNG or WebP');
  });

  it('refuses an empty or truncated file', async () => {
    expect(await rejection(Buffer.alloc(0))).toContain('empty');
    const whole = await solid(400, 400).png().toBuffer();
    expect(await rejection(whole.subarray(0, Math.floor(whole.length / 2)))).toContain(
      'could not be read',
    );
  });

  it('refuses a small file that expands into an enormous picture', async () => {
    // 6000 x 6000 = 36 million pixels of one colour: tiny on disk, huge in memory.
    const bomb = await solid(6000, 6000).png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.length).toBeLessThan(500_000);
    expect(await rejection(bomb)).toContain('could not be read');
  });
});

describe('newImagePath()', () => {
  it('keeps pictures under the business and product, with a fresh name each time', () => {
    const business = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const product = '8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    const first = newImagePath(business, product);
    const second = newImagePath(business, product);
    expect(first).toMatch(new RegExp(`^${business}/${product}/[0-9a-f-]{36}\\.webp$`));
    expect(first).not.toBe(second);
  });
});
