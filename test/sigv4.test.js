// SigV4 against AWS's published examples. The keys below are AWS's documentation examples, not real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, sign, signingKey, uriEncode } from '../src/providers/sigv4.js';

const SUITE = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
const S3_DOCS = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
const SUITE_DATE = new Date(Date.UTC(2015, 7, 30, 12, 36, 0)); // 20150830T123600Z
const S3_DATE = new Date(Date.UTC(2013, 4, 24)); // 20130524T000000Z

test('the signing key of the SigV4 documentation example', () => {
  // https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html (derived key example)
  assert.equal(signingKey(SUITE.secretAccessKey, '20120215', 'us-east-1', 'iam').toString('hex'), 'f4780e2d9f65fa895f9c67b32ce1baf0b0d8a43505a000a1a9e090d414db404d');
});

test('aws-sig-v4-test-suite: get-vanilla and get-vanilla-query-order-key-case', () => {
  let r = sign({ method: 'GET', url: 'https://example.amazonaws.com/', region: 'us-east-1', service: 'service', credentials: SUITE, date: SUITE_DATE });
  assert.equal(r.canonicalRequest, 'GET\n/\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(r.headers.authorization, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
  r = sign({ method: 'GET', url: 'https://example.amazonaws.com/?Param2=value2&Param1=value1', region: 'us-east-1', service: 'service', credentials: SUITE, date: SUITE_DATE });
  assert.equal(r.signature, 'b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500');
});

// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html, "Examples".
test('S3 documentation: GET object with a range', () => {
  const r = sign({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { range: 'bytes=0-9' }, region: 'us-east-1', credentials: S3_DOCS, date: S3_DATE });
  assert.equal(r.signature, 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  assert.equal(r.headers['x-amz-content-sha256'], 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('S3 documentation: PUT object', () => {
  const r = sign({
    method: 'PUT',
    url: `https://examplebucket.s3.amazonaws.com/${uriEncode('test$file.text')}`,
    headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
    payloadHash: sha256Hex('Welcome to Amazon S3.'),
    region: 'us-east-1',
    credentials: S3_DOCS,
    date: S3_DATE,
  });
  assert.equal(r.signature, '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
});

test('S3 documentation: GET bucket lifecycle and list objects', () => {
  let r = sign({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/?lifecycle', region: 'us-east-1', credentials: S3_DOCS, date: S3_DATE });
  assert.equal(r.signature, 'fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543');
  r = sign({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J', region: 'us-east-1', credentials: S3_DOCS, date: S3_DATE });
  assert.equal(r.signature, '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
});

test('uriEncode follows RFC 3986', () => {
  assert.equal(uriEncode("a b/c!*'()~"), 'a%20b%2Fc%21%2A%27%28%29~');
  assert.equal(uriEncode('a b/c', { keepSlash: true }), 'a%20b/c');
});
