import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { db } from "./db/server";
import * as schema from "./db/server/schema";

function getAllowedSignupEmails(): Set<string> {
    const raw = [
        ...(process.env.ALLOWED_SIGNUP_EMAILS?.split(",") ?? []),
        ...(process.env.ADMIN_EMAILS?.split(",") ?? []),
        process.env.ADMIN_EMAIL ?? "",
    ];
    return new Set(raw.map((email) => email.trim().toLowerCase()).filter(Boolean));
}

export const auth = betterAuth({
    database: drizzleAdapter(db, {
        provider: "pg",
        schema: {
            user: schema.user,
            account: schema.account,
            session: schema.session,
            verification: schema.verification,
        }
    }),
    databaseHooks: {
        user: {
            create: {
                before: async (user) => {
                    if (process.env.ALLOW_PUBLIC_SIGNUPS === "true") {
                        return;
                    }
                    const email = user.email?.trim().toLowerCase();
                    if (!email || !getAllowedSignupEmails().has(email)) {
                        throw new APIError("FORBIDDEN", {
                            message:
                                "Registration is not open yet. Trading Diary is still a work in progress.",
                        });
                    }
                },
            },
        },
    },
    trustedOrigins: [
        "http://localhost:3000",
        "http://localhost:3001",
        "http://localhost:3002",
        "https://tradingdiary.app"
    ],
    socialProviders: {
        google: {
            clientId: process.env.GOOGLE_CLIENT_ID as string,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET as string,
            prompt: "select_account",
        },
    },
});
