// Run only on explicit request. The default Worker suite needs neither Docker nor a second repo.
export default {
  root: import.meta.dirname,
  test: { include: ["lifecycle.test.mjs"], testTimeout: 120000 },
};
