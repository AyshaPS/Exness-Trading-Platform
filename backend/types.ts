import { z } from "zod";

export const SignSchema = z.object({
    email : z.string().email(),
    password : z.string().min(6)

})

export const CreateOrderSchema = z.object({
  asset: z.string().min(1),
  type: z.enum(["buy", "sell"]),
  margin: z.number().int().positive(),
  leverage: z.number().int().positive(),
  slippage: z.number().nonnegative().optional()
});
