import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const defaultCategories = [
    { name: 'Produce', description: 'Fresh fruits and vegetables' },
    { name: 'Dairy & Eggs', description: 'Milk, cheese, yogurt, and eggs' },
    { name: 'Bakery', description: 'Bread, pastries, and baked goods' },
    { name: 'Beverages', description: 'Water, juices, soft drinks, tea, and coffee' },
    { name: 'Pantry Staples', description: 'Grains, oils, spices, and canned goods' },
  ];

  for (const cat of defaultCategories) {
    await prisma.category.upsert({
      where: { name: cat.name },
      update: {},
      create: cat,
    });
  }

  const existingSupplier = await prisma.supplier.findFirst({
    where: { name: 'FreshFarms Wholesale' },
  });

  if (!existingSupplier) {
    await prisma.supplier.create({
      data: {
        name: 'FreshFarms Wholesale',
        phone: '+1-555-0100',
        email: 'orders@freshfarms.example',
        address: '100 Market Supply Way',
      },
    });
  }

  console.log('Catalog seed complete (categories and sample supplier).');
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
