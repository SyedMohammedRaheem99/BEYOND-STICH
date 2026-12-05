import { NextResponse } from 'next/server';
import { v2 as cloudinary } from 'cloudinary';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { rateLimit, clientKey, tooManyRequests } from '@/lib/rateLimit';

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

/**
 * POST /api/reviews/upload — a customer's review photo.
 *
 * This is the one place the public can put a file into our Cloudinary
 * account, so it is deliberately narrow:
 *
 *  - Sign-in required. Checkout already requires an account, so every real
 *    buyer has one, and it means an abusive upload is attached to an
 *    identity rather than an anonymous IP.
 *  - Rate limited per account and per IP.
 *  - Images only, checked by MIME type AND by the magic bytes, because the
 *    declared type is just a string the client chose.
 *  - Size capped before anything is sent onward.
 *  - Resized on Cloudinary's side, which also strips EXIF — customer photos
 *    carry GPS coordinates far more often than people expect.
 *
 * Returning only the secure URL, never the upload preset or signature.
 */

const MAX_BYTES = 6 * 1024 * 1024; // 6MB — a phone photo, not a RAW file
const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);

/** Real image files start with recognisable bytes; a renamed .exe does not. */
function looksLikeImage(buf) {
  if (buf.length < 12) return false;
  const b = buf;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true;            // JPEG
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true; // PNG
  const ftyp = b.subarray(4, 8).toString('ascii');
  if (ftyp === 'ftyp') return true;                                            // HEIC/HEIF
  if (b.subarray(0, 4).toString('ascii') === 'RIFF'
    && b.subarray(8, 12).toString('ascii') === 'WEBP') return true;            // WEBP
  return false;
}

export async function POST(request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json(
      { error: 'Please sign in to add a photo to your review.', code: 'AUTH_REQUIRED' },
      { status: 401 }
    );
  }

  // Two ceilings: one per account, one per network, so neither a single
  // account nor a single machine can fill the asset library.
  const wait =
    rateLimit('review-photo-user', session.user.id, 10, 60 * 60 * 1000) ||
    rateLimit('review-photo-ip', clientKey(request), 20, 60 * 60 * 1000);
  if (wait) return tooManyRequests(wait);

  try {
    const formData = await request.formData();
    const file = formData.get('file');

    if (!file || typeof file.arrayBuffer !== 'function') {
      return NextResponse.json({ error: 'No image provided' }, { status: 400 });
    }
    if (!ALLOWED.has(file.type)) {
      return NextResponse.json({ error: 'Please upload a JPG, PNG or WEBP image' }, { status: 400 });
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ error: 'That image is over 6MB — please pick a smaller one' }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    if (!looksLikeImage(buffer)) {
      return NextResponse.json({ error: 'That file is not a valid image' }, { status: 400 });
    }

    const result = await new Promise((resolve, reject) => {
      cloudinary.uploader
        .upload_stream(
          {
            // Its own folder, so customer-supplied media is never mixed with
            // product photography and can be moderated or purged separately.
            folder: 'beyond-stich/review-photos',
            resource_type: 'image',
            transformation: [{ width: 1200, height: 1200, crop: 'limit', quality: 'auto:good' }],
          },
          (error, res) => (error ? reject(error) : resolve(res))
        )
        .end(buffer);
    });

    return NextResponse.json({ url: result.secure_url });
  } catch (error) {
    console.error('[reviews/upload] error:', error);
    return NextResponse.json({ error: 'Could not upload that image' }, { status: 500 });
  }
}
