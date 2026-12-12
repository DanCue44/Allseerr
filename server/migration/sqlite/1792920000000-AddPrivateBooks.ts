import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPrivateBooks1792920000000 implements MigrationInterface {
  name = 'AddPrivateBooks1792920000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media" ADD COLUMN "isPrivate" boolean NOT NULL DEFAULT (0)`
    );
    await queryRunner.query(
      `ALTER TABLE "media" ADD COLUMN "privateSource" varchar`
    );
    await queryRunner.query(
      `ALTER TABLE "user_settings" ADD COLUMN "seePrivateBooks" boolean`
    );
    await queryRunner.query(
      `CREATE TABLE "private_book_access" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "createdAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP), "mediaId" integer NOT NULL, "userId" integer NOT NULL, CONSTRAINT "UNIQUE_PRIVATE_BOOK_ACCESS" UNIQUE ("mediaId", "userId"), CONSTRAINT "FK_private_book_access_media" FOREIGN KEY ("mediaId") REFERENCES "media" ("id") ON DELETE CASCADE ON UPDATE NO ACTION, CONSTRAINT "FK_private_book_access_user" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_private_book_access_media" ON "private_book_access" ("mediaId") `
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_private_book_access_user" ON "private_book_access" ("userId") `
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_private_book_access_user"`);
    await queryRunner.query(`DROP INDEX "IDX_private_book_access_media"`);
    await queryRunner.query(`DROP TABLE "private_book_access"`);
    await queryRunner.query(
      `ALTER TABLE "user_settings" DROP COLUMN "seePrivateBooks"`
    );
    await queryRunner.query(`ALTER TABLE "media" DROP COLUMN "privateSource"`);
    await queryRunner.query(`ALTER TABLE "media" DROP COLUMN "isPrivate"`);
  }
}
