// The Lepoly tab reaches Lepoly only through /api/lepoly/…, and only on the routes the API documents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowedLepolyRoute } from '../src/server.js';

const id = '01a28737-b6b5-7b89-af5b-f4bedadc6108';

test('every route the Lepoly tab calls is allowed', () => {
  const used = [
    ['GET', '/key'],
    ['GET', '/libraries'],
    ['POST', '/libraries'],
    ['DELETE', `/libraries/${id}`],
    ['GET', `/libraries/${id}/assets`],
    ['GET', `/libraries/${id}/collections`],
    ['POST', `/libraries/${id}/collections`],
    ['PATCH', `/collections/${id}`],
    ['DELETE', `/collections/${id}`],
    ['GET', `/collections/${id}/assets`],
    ['POST', `/collections/${id}/assets`],
    ['DELETE', `/collections/${id}/assets/${id}`],
    ['GET', `/assets/${id}`],
    ['PATCH', `/assets/${id}`],
    ['DELETE', `/assets/${id}`],
    ['GET', `/assets/${id}/versions`],
    ['DELETE', `/assets/${id}/versions/${id}`],
    ['POST', `/assets/${id}/versions/${id}/publish`],
    ['POST', `/assets/${id}/versions/${id}/make-current`],
    ['GET', `/assets/${id}/versions/${id}/download`],
    ['POST', `/assets/${id}/versions/${id}/exports`],
    ['GET', `/assets/${id}/versions/${id}/exports/glb`],
    ['GET', '/search'],
  ];
  for (const [method, path] of used) assert.ok(allowedLepolyRoute(method, path), `${method} ${path}`);
});

test('anything else is refused', () => {
  const refused = [
    ['PUT', `/assets/${id}`], // wrong method
    ['POST', '/key'],
    ['GET', '/admin'],
    ['GET', `/assets/${id}/../../key`], // traversal
    ['GET', `/assets/${id}%2F..%2Fkey`],
    ['GET', `/assets/${id}/versions/${id}/download/extra`],
    ['POST', `/uploads/${id}/complete`], // files go through /api/files, where this process sends the bytes
    ['POST', `/libraries/${id}/uploads`],
    ['POST', `/assets/${id}/uploads`],
    ['GET', ''],
  ];
  for (const [method, path] of refused) assert.equal(allowedLepolyRoute(method, path), false, `${method} ${path}`);
});
