/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/test/**/*.test.ts'],
  setupFiles: ['dotenv/config'],
  // 테스트마다 bcrypt 해시(가입·로그인)를 거쳐 기본 5초는 부하가 있을 때 간헐적으로 넘친다.
  testTimeout: 20000,
};
