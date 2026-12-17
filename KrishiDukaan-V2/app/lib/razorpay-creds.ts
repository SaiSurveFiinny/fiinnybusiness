const live = process.env.RAZORPAY_MODE === 'live';
export const rzpKeyId = live ? process.env.RAZORPAY_KEY_ID_LIVE! : process.env.RAZORPAY_KEY_ID!;
export const rzpKeySecret = live ? process.env.RAZORPAY_KEY_SECRET_LIVE! : process.env.RAZORPAY_KEY_SECRET!;
