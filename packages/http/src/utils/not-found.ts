export const notFound = () =>
  Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });
