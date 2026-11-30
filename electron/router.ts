import { initTRPC } from "@trpc/server";
import { prisma } from "./prisma";
import { assertYearInScope } from "./yearScope";
import * as z from "zod";
// HACK: The `superjson` library is ESM-only (does not support CJS), while our codebase is CJS.
// This is a workaround to still get to use the latest version of the library from our codebase.
// https://github.com/blitz-js/superjson/issues/268
// https://www.npmjs.com/package/fix-esm
import SuperJSON from "superjson";

const t = initTRPC.create({
  transformer: SuperJSON,
});

const employeeRoleSchema = z.enum([
  "LAP_SO",
  "NHAP_SO_LIEU",
  "DICH_VU_KH",
  "XUAT_HOA_DON",
  "BHXH",
]);

// Chuỗi tuỳ chọn: trim, rỗng → null (MST trống phải là NULL để không đụng unique).
const optText = z
  .string()
  .nullable()
  .optional()
  .transform((v) => (v == null ? v : v.trim() === "" ? null : v.trim()));

// So tên không phân biệt hoa/thường, khoảng trắng thừa, dạng Unicode (NFC/NFD).
const nameKey = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

export const appRouter = t.router({
  // ─── Company ─────────────────────────────────────────────────────────────────
  companies: t.procedure.query(() => {
    return prisma.company.findMany({
      include: {
        employeeAssignments: {
          include: { employee: true },
        },
      },
      orderBy: { companyName: "asc" },
    });
  }),

  companiesWithPayments: t.procedure.query(() => {
    return prisma.company.findMany({
      include: {
        employeeAssignments: {
          include: { employee: true },
        },
        payments: {
          orderBy: [{ year: "desc" }, { month: "desc" }],
          include: { batch: { include: { enteredBy: true } } },
        },
      },
      orderBy: { companyName: "asc" },
    });
  }),

  companyById: t.procedure
    .input(z.object({ id: z.number() }))
    .query(({ input }) => {
      return prisma.company.findUnique({
        where: { id: input.id },
        include: {
          employeeAssignments: {
            include: { employee: true },
          },
          payments: {
            orderBy: [{ year: "desc" }, { month: "desc" }],
          },
        },
      });
    }),

  createCompany: t.procedure
    .input(
      z.object({
        companyName: z.string().trim().min(1),
        taxId: optText,
        serviceFee: z.number().nullable().optional(),
        otherTasks: optText,
        aliases: optText,
      })
    )
    .mutation(({ input }) => {
      return prisma.company.create({ data: input });
    }),

  updateCompany: t.procedure
    .input(
      z.object({
        id: z.number(),
        data: z.object({
          companyName: z.string().trim().min(1).optional(),
          taxId: optText,
          serviceFee: z.number().nullable().optional(),
          otherTasks: optText,
          aliases: optText,
        }),
      })
    )
    .mutation(({ input }) => {
      return prisma.company.update({
        where: { id: input.id },
        data: input.data,
      });
    }),

  deleteCompany: t.procedure
    .input(z.object({ id: z.number() }))
    .mutation(({ input }) => {
      return prisma.company.delete({ where: { id: input.id } });
    }),

  // Nhập "file data tổng" (TongHop_NAP.xlsx): tạo/cập nhật công ty + nhân viên + phân công
  // trong 1 transaction. Chạy lại nhiều lần được (khớp theo MST; không MST → theo tên):
  // - serviceFee chỉ ghi khi file có số (file chưa điền phí → giữ phí đang có).
  // - Phân công của công ty có trong file được đặt lại ĐÚNG theo file (file là nguồn chuẩn).
  importCompanyMaster: t.procedure
    .input(
      z.object({
        rows: z
          .array(
            z.object({
              taxId: optText,
              companyName: z.string().trim().min(1),
              serviceFee: z.number().nonnegative().nullable(),
              otherTasks: optText,
              aliases: optText,
              assignments: z.array(
                z.object({ role: employeeRoleSchema, name: z.string().trim().min(1) }),
              ),
            }),
          )
          .min(1),
      }),
    )
    .mutation(async ({ input }) => {
      return prisma.$transaction(
        async (tx) => {
          const result = {
            created: 0,
            updated: 0,
            employeesCreated: [] as string[],
            assignmentsAdded: 0,
            assignmentsRemoved: 0,
          };

          // Nạp sẵn để không truy vấn lặp.
          const companies = await tx.company.findMany({
            select: { id: true, taxId: true, companyName: true },
          });
          const byTaxId = new Map(
            companies.filter((c) => c.taxId).map((c) => [c.taxId!.trim(), c.id]),
          );
          const byNameNoTax = new Map(
            companies.filter((c) => !c.taxId).map((c) => [nameKey(c.companyName), c.id]),
          );
          const employees = await tx.employee.findMany();
          const empByName = new Map(employees.map((e) => [nameKey(e.fullName), e.id]));

          const ensureEmployee = async (name: string) => {
            const key = nameKey(name);
            const found = empByName.get(key);
            if (found) return found;
            const e = await tx.employee.create({
              data: { fullName: name.normalize("NFC").trim().replace(/\s+/g, " ") },
            });
            empByName.set(key, e.id);
            result.employeesCreated.push(e.fullName);
            return e.id;
          };

          for (const row of input.rows) {
            const taxId = row.taxId ?? null;
            let companyId = taxId
              ? byTaxId.get(taxId)
              : byNameNoTax.get(nameKey(row.companyName));

            const data = {
              companyName: row.companyName,
              otherTasks: row.otherTasks ?? null,
              aliases: row.aliases ?? null,
              ...(row.serviceFee != null && { serviceFee: row.serviceFee }),
            };
            if (companyId) {
              await tx.company.update({ where: { id: companyId }, data });
              result.updated++;
            } else {
              const c = await tx.company.create({ data: { ...data, taxId } });
              companyId = c.id;
              if (taxId) byTaxId.set(taxId, c.id);
              else byNameNoTax.set(nameKey(row.companyName), c.id);
              result.created++;
            }

            // Phân công mong muốn theo file
            const wanted = new Map<string, { employeeId: number; role: (typeof row.assignments)[number]["role"] }>();
            for (const a of row.assignments) {
              const employeeId = await ensureEmployee(a.name);
              wanted.set(`${employeeId}|${a.role}`, { employeeId, role: a.role });
            }
            const current = await tx.companyEmployee.findMany({ where: { companyId } });
            const toRemove = current.filter((c) => !wanted.has(`${c.employeeId}|${c.role}`));
            if (toRemove.length) {
              await tx.companyEmployee.deleteMany({
                where: { id: { in: toRemove.map((c) => c.id) } },
              });
              result.assignmentsRemoved += toRemove.length;
            }
            const have = new Set(current.map((c) => `${c.employeeId}|${c.role}`));
            for (const [key, w] of wanted) {
              if (have.has(key)) continue;
              await tx.companyEmployee.create({ data: { companyId, ...w } });
              result.assignmentsAdded++;
            }
          }
          return result;
        },
        { timeout: 120_000, maxWait: 10_000 },
      );
    }),

  // ─── Employee ────────────────────────────────────────────────────────────────
  employees: t.procedure.query(() => {
    return prisma.employee.findMany({
      include: {
        companyAssignments: {
          include: { company: true },
        },
      },
      orderBy: { fullName: "asc" },
    });
  }),

  employeeById: t.procedure
    .input(z.object({ id: z.number() }))
    .query(({ input }) => {
      return prisma.employee.findUnique({
        where: { id: input.id },
        include: {
          companyAssignments: {
            include: { company: true },
          },
        },
      });
    }),

  createEmployee: t.procedure
    .input(z.object({ fullName: z.string() }))
    .mutation(({ input }) => {
      return prisma.employee.create({ data: input });
    }),

  updateEmployee: t.procedure
    .input(
      z.object({
        id: z.number(),
        data: z.object({
          fullName: z.string().optional(),
        }),
      })
    )
    .mutation(({ input }) => {
      return prisma.employee.update({
        where: { id: input.id },
        data: input.data,
      });
    }),

  deleteEmployee: t.procedure
    .input(z.object({ id: z.number() }))
    .mutation(({ input }) => {
      return prisma.employee.delete({ where: { id: input.id } });
    }),

  // ─── CompanyEmployee (assignments) ───────────────────────────────────────────
  companyEmployees: t.procedure
    .input(
      z.object({
        companyId: z.number().optional(),
        employeeId: z.number().optional(),
        role: employeeRoleSchema.optional(),
      })
    )
    .query(({ input }) => {
      return prisma.companyEmployee.findMany({
        where: {
          ...(input.companyId !== undefined && { companyId: input.companyId }),
          ...(input.employeeId !== undefined && { employeeId: input.employeeId }),
          ...(input.role !== undefined && { role: input.role }),
        },
        include: {
          company: true,
          employee: true,
        },
      });
    }),

  assignEmployeeToCompany: t.procedure
    .input(
      z.object({
        companyId: z.number(),
        employeeId: z.number(),
        role: employeeRoleSchema,
      })
    )
    .mutation(({ input }) => {
      return prisma.companyEmployee.create({ data: input });
    }),

  removeEmployeeFromCompany: t.procedure
    .input(z.object({ id: z.number() }))
    .mutation(({ input }) => {
      return prisma.companyEmployee.delete({ where: { id: input.id } });
    }),

  // ─── Payment ─────────────────────────────────────────────────────────────────
  payments: t.procedure
    .input(
      z.object({
        companyId: z.number().optional(),
        year: z.number().optional(),
        month: z.number().optional(),
      })
    )
    .query(({ input }) => {
      return prisma.payment.findMany({
        where: {
          ...(input.companyId !== undefined && { companyId: input.companyId }),
          ...(input.year !== undefined && { year: input.year }),
          ...(input.month !== undefined && { month: input.month }),
        },
        include: { company: true },
        orderBy: [{ year: "desc" }, { month: "desc" }, { company: { companyName: "asc" } }],
      });
    }),

  createPayment: t.procedure
    .input(
      z.object({
        companyId: z.number(),
        month: z.number().int().min(1).max(12),
        year: z.number().int().min(2000),
        note: z.string().nullable().optional(),
        amount: z.number().nullable().optional(),
        collectionDate: z.string().datetime().nullable().optional(),
      })
    )
    .mutation(({ input }) => {
      assertYearInScope(input.month, input.year);
      return prisma.payment.create({
        data: {
          companyId: input.companyId,
          month: input.month,
          year: input.year,
          note: input.note || null,
          amount: input.amount || null,
          collectionDate: input.collectionDate ? new Date(input.collectionDate) : null,
        },
      });
    }),

  updatePayment: t.procedure
    .input(
      z.object({
        id: z.number(),
        data: z.object({
          month: z.number().int().min(1).max(12).optional(),
          year: z.number().int().min(2000).optional(),
          note: z.string().nullable().optional(),
          amount: z.number().nullable().optional(),
          collectionDate: z.string().datetime().nullable().optional(),
        }),
      })
    )
    .mutation(async ({ input }) => {
      const { month, year, note, amount, collectionDate } = input.data;
      if (year !== undefined) assertYearInScope(month ?? 1, year);

      const updateData: any = {};
      if (month !== undefined) updateData.month = month;
      if (year !== undefined) updateData.year = year;
      if (note !== undefined) updateData.note = note;
      if (amount !== undefined) updateData.amount = amount;
      if (collectionDate !== undefined) {
        updateData.collectionDate = collectionDate ? new Date(collectionDate) : null;
      }

      return prisma.payment.update({
        where: { id: input.id },
        data: updateData,
      });
    }),

  deletePayment: t.procedure
    .input(z.object({ id: z.number() }))
    .mutation(({ input }) => {
      return prisma.payment.delete({ where: { id: input.id } });
    }),

  // Xóa hàng loạt: xóa nguyên khối các phiếu theo danh sách id (1 round-trip).
  deletePayments: t.procedure
    .input(z.object({ ids: z.array(z.number()).min(1) }))
    .mutation(async ({ input }) => {
      const result = await prisma.payment.deleteMany({
        where: { id: { in: input.ids } },
      });
      return { count: result.count };
    }),

  // ─── Bulk Payment ─────────────────────────────────────────────────────────
  // Tạo 1 "phiếu thu" (PaymentBatch) gom nhiều dòng thu. Mỗi dòng = (công ty × kỳ),
  // 1 phiếu có thể gồm NHIỀU kỳ (T/Q) — cùng 1 công ty xuất hiện ở nhiều kỳ khác nhau.
  // Mỗi dòng tạo ra 1 Payment gắn batchId của phiếu.
  // Nếu truyền `batchId` → THÊM dòng vào phiếu đã có thay vì tạo phiếu mới.
  bulkCreatePayments: t.procedure
    .input(
      z.object({
        // Danh sách dòng thu: mỗi dòng là 1 công ty ở 1 kỳ (tháng/năm) cụ thể.
        items: z
          .array(
            z.object({
              companyId: z.number(),
              month: z.number().int().min(1).max(12),
              year: z.number().int().min(2000),
              // Số tiền theo từng dòng (dùng khi import Excel). Null/thiếu → lấy serviceFee.
              amount: z.number().nullable().optional(),
              // Ghi chú theo từng dòng. Thiếu → dùng ghi chú cấp phiếu (input.note).
              note: z.string().nullable().optional(),
            })
          )
          .min(1),
        collectionDate: z.string().datetime().nullable().optional(),
        note: z.string().nullable().optional(),
        enteredById: z.number().nullable().optional(), // người nhập (nhân viên)
        batchId: z.number().optional(), // có → thêm vào phiếu này thay vì tạo mới
      })
    )
    .mutation(async ({ input }) => {
      const results: {
        createdCount: number;
        skipped: { companyId: number; month: number; year: number }[];
        failedCount: number;
        periods: string[]; // các kỳ "T{mm}/{yyyy}" đã tạo được (cho header kết quả)
        batchId: number | null;
      } = {
        createdCount: 0,
        skipped: [],
        failedCount: 0,
        periods: [],
        batchId: null,
      };

      // Chặn trước khi tạo phiếu: mọi kỳ phải thuộc DB năm đang mở.
      for (const item of input.items) assertYearInScope(item.month, item.year);

      const collectionDate = input.collectionDate
        ? new Date(input.collectionDate)
        : null;

      // Chế độ thêm vào phiếu có sẵn: lấy phiếu; chế độ tạo mới: tạo phiếu trước để
      // lấy id gắn cho các payment. Kỳ đại diện của phiếu = kỳ của dòng đầu tiên.
      const isExisting = input.batchId != null;
      const batch = isExisting
        ? await prisma.paymentBatch.findUnique({ where: { id: input.batchId! } })
        : await prisma.paymentBatch.create({
            data: {
              month: input.items[0].month,
              year: input.items[0].year,
              collectionDate,
              note: input.note || null,
              enteredById: input.enteredById ?? null,
            },
          });

      if (!batch) throw new Error("Không tìm thấy phiếu thu để thêm công ty.");
      results.batchId = batch.id;

      // Cache serviceFee để không truy vấn lặp cùng 1 công ty ở nhiều kỳ.
      const feeCache = new Map<number, number | null>();
      const periodSet = new Set<string>();

      for (const item of input.items) {
        const { companyId, month, year } = item;
        try {
          // Skip if a payment already exists for this company/month/year
          const existing = await prisma.payment.findFirst({
            where: { companyId, month, year },
          });

          if (existing) {
            results.skipped.push({ companyId, month, year });
            continue;
          }

          // Pre-fill amount from company's serviceFee (cache theo công ty)
          if (!feeCache.has(companyId)) {
            const company = await prisma.company.findUnique({
              where: { id: companyId },
              select: { serviceFee: true },
            });
            feeCache.set(companyId, company?.serviceFee ?? null);
          }

          await prisma.payment.create({
            data: {
              companyId,
              month,
              year,
              collectionDate,
              // Ưu tiên số tiền theo dòng (import Excel); nếu không có → serviceFee.
              amount: item.amount ?? feeCache.get(companyId) ?? null,
              note: item.note ?? input.note ?? null,
              batchId: batch.id,
            },
          });

          results.createdCount += 1;
          periodSet.add(`T${String(month).padStart(2, "0")}/${year}`);
        } catch {
          results.failedCount += 1;
        }
      }

      results.periods = Array.from(periodSet).sort();

      // Không tạo ra payment nào (mọi dòng đều đã có) → bỏ phiếu rỗng, NHƯNG chỉ xóa
      // phiếu do lần gọi này tạo ra, không đụng phiếu có sẵn.
      if (results.createdCount === 0 && !isExisting) {
        await prisma.paymentBatch.delete({ where: { id: batch.id } });
        results.batchId = null;
      }

      return results;
    }),
});

export type AppRouter = typeof appRouter;
