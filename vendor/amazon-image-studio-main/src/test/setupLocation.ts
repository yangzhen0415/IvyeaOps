if (typeof globalThis.location === 'undefined') {
  ;(globalThis as unknown as { location: Location }).location = {
    origin: 'http://localhost',
    href: 'http://localhost/',
    protocol: 'http:',
    host: 'localhost',
    hostname: 'localhost',
    pathname: '/',
    search: '',
    hash: '',
  } as Location
}
