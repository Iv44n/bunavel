export const uncaught = (error: unknown) => {
  console.error('[bunavel] Uncaught server error:', error);

  return Response.json({ statusCode: 500, message: 'Internal Server Error' }, { status: 500 });
};
