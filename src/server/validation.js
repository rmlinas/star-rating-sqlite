export const MAX_BODY_BYTES = 4096;
export const MAX_AGGREGATE_COUNT = 100_000_000;

const ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const VOTER_ID = /^[A-Za-z0-9_-]{16,128}$/;
const SUBMISSION_ID = /^[A-Za-z0-9_-]{8,128}$/;

export class HttpError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function validateItemId(value) {
  if (typeof value !== 'string' || !ITEM_ID.test(value)) {
    throw new HttpError(
      400,
      'invalid_item_id',
      'itemId must be 1–128 characters: letters, digits, dot, underscore, colon, or hyphen; it must start with a letter or digit.',
    );
  }
  return value;
}

export function validateVotePayload(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'invalid_json', 'The JSON body must be an object.');
  }

  const allowed = new Set(['itemId', 'vote', 'voterId', 'submissionId', 'website']);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new HttpError(400, 'invalid_input', 'The body contains unsupported fields.');
  }

  const itemId = validateItemId(value.itemId);
  if (typeof value.vote !== 'number' || !Number.isInteger(value.vote) || value.vote < 1 || value.vote > 5) {
    throw new HttpError(400, 'invalid_vote', 'vote must be a JSON integer from 1 through 5.');
  }
  if (typeof value.voterId !== 'string' || !VOTER_ID.test(value.voterId)) {
    throw new HttpError(400, 'invalid_voter_id', 'voterId must be 16–128 URL-safe characters.');
  }
  if (typeof value.submissionId !== 'string' || !SUBMISSION_ID.test(value.submissionId)) {
    throw new HttpError(400, 'invalid_submission_id', 'submissionId must be 8–128 URL-safe characters.');
  }
  if (value.website !== undefined && value.website !== '') {
    throw new HttpError(400, 'invalid_input', 'The submission was rejected.');
  }

  return {
    itemId,
    vote: value.vote,
    voterId: value.voterId,
    submissionId: value.submissionId,
  };
}

export function roundedAverage(sum, count) {
  if (count === 0) return null;
  return Math.floor((200 * sum + count) / (2 * count)) / 100;
}

export function aggregateResponse(itemId, sum, count) {
  return {
    itemId,
    count,
    average: roundedAverage(sum, count),
  };
}
