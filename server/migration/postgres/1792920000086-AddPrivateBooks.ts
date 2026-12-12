import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPrivateBooks1792920000086 implements MigrationInterface {
  name = 'AddPrivateBooks1792920000086';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media" ADD "isPrivate" boolean NOT NULL DEFAULT false`
    );
    await queryRunner.query(
      `ALTER TABLE "media" ADD "privateSource" character varying`
    );
    await queryRunner.query(
      `ALTER TABLE "user_settings" ADD "seePrivateBooks" boolean`
    );
    await queryRunner.query(
      `CREATE TABLE "private_book_access" ("id" SERIAL NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "mediaId" integer NOT NULL, "userId" integer NOT NULL, CONSTRAINT "UNIQUE_PRIVATE_BOOK_ACCESS" UNIQUE ("mediaId", "userId"), CONSTRAINT "PK_private_book_access" PRIMARY KEY ("id"))`
    );
    await queryRunner.query(
      `ALTER TABLE "private_book_access" ADD CONSTRAINT "FK_private_book_access_media" FOREIGN KEY ("mediaId") REFERENCES "media"("id") ON DELETE CASCADE ON UPDATE NO ACTION`
    );
    await queryRunner.query(
      `ALTER TABLE "private_book_access" ADD CONSTRAINT "FK_private_book_access_user" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION`
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_private_book_access_media" ON "private_book_access" ("mediaId") `
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_private_book_access_user" ON "private_book_access" ("userId") `
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_private_book_access_user"`
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_private_book_access_media"`
    );
    await queryRunner.query(
      `ALTER TABLE "private_book_access" DROP CONSTRAINT "FK_private_book_access_user"`
    );
    await queryRunner.query(
      `ALTER TABLE "private_book_access" DROP CONSTRAINT "FK_private_book_access_media"`
    );
    await queryRunner.query(`DROP TABLE "private_book_access"`);
    await queryRunner.query(
      `ALTER TABLE "user_settings" DROP COLUMN "seePrivateBooks"`
    );
    await queryRunner.query(`ALTER TABLE "media" DROP COLUMN "privateSource"`);
    await queryRunner.query(`ALTER TABLE "media" DROP COLUMN "isPrivate"`);
  }
}
