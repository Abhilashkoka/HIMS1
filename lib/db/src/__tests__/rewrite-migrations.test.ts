import { describe, it, expect } from "vitest";

import { rewriteSql, rewriteStatement } from "../rewrite-migrations";

const BREAK = "--> statement-breakpoint";

describe("rewriteStatement", () => {
  describe("CREATE TABLE", () => {
    it("adds IF NOT EXISTS to a bare CREATE TABLE", () => {
      const input = 'CREATE TABLE "patients" (\n"id" serial PRIMARY KEY\n);';
      expect(rewriteStatement(input)).toBe(
        'CREATE TABLE IF NOT EXISTS "patients" (\n"id" serial PRIMARY KEY\n);',
      );
    });

    it("is a no-op when IF NOT EXISTS is already present", () => {
      const input = 'CREATE TABLE IF NOT EXISTS "patients" (\n"id" serial\n);';
      expect(rewriteStatement(input)).toBe(input);
    });

    it("preserves leading comments while rewriting the statement body", () => {
      const input =
        '-- new table\nCREATE TABLE "departments" (\n"id" serial\n);';
      expect(rewriteStatement(input)).toBe(
        '-- new table\nCREATE TABLE IF NOT EXISTS "departments" (\n"id" serial\n);',
      );
    });
  });

  describe("CREATE INDEX / CREATE UNIQUE INDEX", () => {
    it("adds IF NOT EXISTS to a bare CREATE INDEX", () => {
      const input = 'CREATE INDEX "idx_x" ON "t" ("c");';
      expect(rewriteStatement(input)).toBe(
        'CREATE INDEX IF NOT EXISTS "idx_x" ON "t" ("c");',
      );
    });

    it("adds IF NOT EXISTS to a bare CREATE UNIQUE INDEX", () => {
      const input = 'CREATE UNIQUE INDEX "uq_x" ON "t" ("c");';
      expect(rewriteStatement(input)).toBe(
        'CREATE UNIQUE INDEX IF NOT EXISTS "uq_x" ON "t" ("c");',
      );
    });

    it("is a no-op when the index already guards with IF NOT EXISTS", () => {
      const unique = 'CREATE UNIQUE INDEX IF NOT EXISTS "uq_x" ON "t" ("c");';
      const plain = 'CREATE INDEX IF NOT EXISTS "idx_x" ON "t" ("c");';
      expect(rewriteStatement(unique)).toBe(unique);
      expect(rewriteStatement(plain)).toBe(plain);
    });
  });

  describe("CREATE TYPE ... AS ENUM", () => {
    it("wraps the enum in a duplicate-object-tolerant DO block", () => {
      const input =
        `CREATE TYPE "public"."rbac_audit_result" AS ENUM('allowed', 'denied');`;
      expect(rewriteStatement(input)).toBe(
        [
          "DO $$ BEGIN",
          `  CREATE TYPE "public"."rbac_audit_result" AS ENUM('allowed', 'denied');`,
          "EXCEPTION",
          "  WHEN duplicate_object THEN NULL;",
          "  WHEN duplicate_table THEN NULL;",
          "END $$;",
        ].join("\n"),
      );
    });
  });

  describe("ALTER TABLE ... ADD CONSTRAINT", () => {
    it("wraps an ADD CONSTRAINT in a duplicate-object-tolerant DO block", () => {
      const input =
        'ALTER TABLE "doctors" ADD CONSTRAINT "doctors_dept_fk" FOREIGN KEY ("department_id") REFERENCES "departments"("id");';
      expect(rewriteStatement(input)).toBe(
        [
          "DO $$ BEGIN",
          '  ALTER TABLE "doctors" ADD CONSTRAINT "doctors_dept_fk" FOREIGN KEY ("department_id") REFERENCES "departments"("id");',
          "EXCEPTION",
          "  WHEN duplicate_object THEN NULL;",
          "  WHEN duplicate_table THEN NULL;",
          "END $$;",
        ].join("\n"),
      );
    });
  });

  describe("statements that must be left untouched", () => {
    it("leaves a hand-written DO $$ ... $$; block alone", () => {
      const input = [
        "DO $$ BEGIN",
        `  CREATE TYPE "x" AS ENUM('a');`,
        "EXCEPTION",
        "  WHEN duplicate_object THEN NULL;",
        "END $$;",
      ].join("\n");
      expect(rewriteStatement(input)).toBe(input);
    });

    it("leaves an ALTER TABLE ... ADD COLUMN alone", () => {
      const input = 'ALTER TABLE "patients" ADD COLUMN "abha_id" varchar(30);';
      expect(rewriteStatement(input)).toBe(input);
    });

    it("does not wrap an ALTER TABLE that mixes ADD COLUMN and ADD CONSTRAINT", () => {
      const input =
        'ALTER TABLE "t" ADD COLUMN "c" integer, ADD CONSTRAINT "t_c_fk" FOREIGN KEY ("c") REFERENCES "o"("id");';
      expect(rewriteStatement(input)).toBe(input);
    });

    it("leaves DROP / ALTER COLUMN style ALTER TABLE statements alone", () => {
      const drop = 'ALTER TABLE "t" DROP CONSTRAINT "t_c_fk";';
      const alter = 'ALTER TABLE "t" ALTER COLUMN "c" SET NOT NULL;';
      expect(rewriteStatement(drop)).toBe(drop);
      expect(rewriteStatement(alter)).toBe(alter);
    });

    it("leaves an empty / comment-only statement alone", () => {
      const input = "-- just a comment\n";
      expect(rewriteStatement(input)).toBe(input);
    });
  });
});

describe("rewriteSql", () => {
  it("rewrites each statement across breakpoints while preserving surrounding whitespace", () => {
    const input = [
      'CREATE TABLE "patients" (\n"id" serial\n);',
      'CREATE INDEX "idx_p" ON "patients" ("id");',
      `CREATE TYPE "mood" AS ENUM('ok');`,
    ].join(`\n${BREAK}\n`);

    const output = rewriteSql(input);

    expect(output).toContain('CREATE TABLE IF NOT EXISTS "patients"');
    expect(output).toContain('CREATE INDEX IF NOT EXISTS "idx_p"');
    expect(output).toContain("DO $$ BEGIN");
    // Breakpoints are preserved verbatim.
    expect(output.split(BREAK)).toHaveLength(3);
  });

  it("is idempotent: running it twice yields identical bytes", () => {
    const input = [
      'CREATE TABLE "patients" (\n"id" serial\n);',
      'CREATE UNIQUE INDEX "uq_p" ON "patients" ("id");',
      `CREATE TYPE "mood" AS ENUM('ok', 'bad');`,
      'ALTER TABLE "doctors" ADD CONSTRAINT "doctors_fk" FOREIGN KEY ("d") REFERENCES "departments"("id");',
    ].join(`\n${BREAK}\n`);

    const once = rewriteSql(input);
    const twice = rewriteSql(once);
    expect(twice).toBe(once);
  });

  it("is a true no-op on an already-idempotent file", () => {
    const input = [
      'CREATE TABLE IF NOT EXISTS "patients" (\n"id" serial\n);',
      'CREATE INDEX IF NOT EXISTS "idx_p" ON "patients" ("id");',
      [
        "DO $$ BEGIN",
        `  CREATE TYPE "mood" AS ENUM('ok');`,
        "EXCEPTION",
        "  WHEN duplicate_object THEN NULL;",
        "END $$;",
      ].join("\n"),
    ].join(`\n${BREAK}\n`);

    expect(rewriteSql(input)).toBe(input);
  });

  it("preserves a trailing newline at the end of the file", () => {
    const input = 'CREATE TABLE "patients" (\n"id" serial\n);\n';
    const output = rewriteSql(input);
    expect(output.endsWith(");\n")).toBe(true);
  });
});
