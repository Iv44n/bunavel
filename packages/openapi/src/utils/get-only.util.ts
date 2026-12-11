/** GET/HEAD only. Mounted with `exact`, so it sees just `path` and `path/`. */
export function getOnly(respond: () => Response): (req: Request) => Response {
  return (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return Response.json(
        { statusCode: 405, message: 'Method Not Allowed' },
        { status: 405, headers: { allow: 'GET, HEAD' } },
      );
    }

    return respond();
  };
}
