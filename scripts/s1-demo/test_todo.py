import unittest

from todo import add, done, render


class TodoTest(unittest.TestCase):
    def test_add_and_render(self):
        items = add(add([], "牛乳を買う"), "電話する")
        self.assertEqual(render(items), "1. [ ] 牛乳を買う\n2. [ ] 電話する")

    def test_done_marks_the_listed_number(self):
        items = add(add([], "牛乳を買う"), "電話する")
        self.assertEqual(render(done(items, 1)), "1. [x] 牛乳を買う\n2. [ ] 電話する")


if __name__ == "__main__":
    unittest.main()
