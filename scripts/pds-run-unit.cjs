const { spawnSync } = require('node:child_process');
const args = ["--test", "-r", "ts-node/register/transpile-only", "tests/testDatabaseSafety.test.ts", "tests/imageStorage.test.ts", "tests/imageStorageService.test.ts", "tests/mediaStorageWorker.test.ts", "tests/uploadedImageSanitizer.test.ts", "tests/citizenAddressValidator.test.ts", "tests/userEmailNormalization.test.ts", "tests/optionalCitizenCpf.test.ts", "tests/sentryValidationFilter.test.ts", "tests/serviceRequestReadAccess.test.ts", "tests/notificationEmail.test.ts", "tests/optionalRequestPhotos.test.ts"];
args.push("tests/municipalityState.test.ts");
args.push("tests/userBirthDate.test.ts");
const result = spawnSync(process.execPath, args, { stdio: 'inherit', env: { ...process.env, NODE_ENV: 'test', DEMAND_EMAIL_NOTIFICATIONS_ENABLED: 'true' } });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
