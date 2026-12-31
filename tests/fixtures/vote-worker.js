import {RatingService} from '../../src/server/rating-service.js';

const input = JSON.parse(process.argv[2]);
const service = new RatingService({dbPath: input.dbPath, hmacSecret: input.hmacSecret});
try {
  const result = service.submit(input.payload);
  process.stdout.write(JSON.stringify(result));
} finally {
  service.close();
}
